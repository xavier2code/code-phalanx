package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"pi/apps/desktop-launcher/internal/authbroker"
	"pi/apps/desktop-launcher/internal/localauthproxy"
	"pi/packages/protocol"
	"pi/packages/redaction"
)

// This is the Layer 1 skeleton. It wires:
//   - single-instance lock
//   - local auth broker (Unix socket / named pipe + PLUGIN_SECRET)
//   - local auth reverse proxy (browser gate -> upstream pi-web)
//   - control state machine + SSE control event fanout
//
// OAuth2 PKCE login flow, process supervision of pi-web, tunnels and auto-update
// are added on top of this skeleton in subsequent commits.
func main() {
	platformBase := flag.String("platform", "http://127.0.0.1:8080", "platform-api base URL")
	proxyPort := flag.Int("proxy-port", 0, "local auth proxy port (0 = ephemeral)")
	upstream := flag.String("upstream", "http://127.0.0.1:8090", "upstream pi-web server URL")
	flag.Parse()

	appRoot, err := appDataDir()
	if err != nil {
		log.Fatal(err)
	}
	runDir := filepath.Join(appRoot, "run")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		log.Fatal(err)
	}

	lockFile := filepath.Join(runDir, "app.lock")
	ln, err := acquireSingleInstance(lockFile)
	if err != nil {
		log.Fatalf("another instance is running: %v", err)
	}
	defer releaseSingleInstance(ln, lockFile)

	state := protocol.AuthUnauthenticated
	getState := func() protocol.LauncherAuthState { return state }

	redactor, err := redaction.NewDefaultEngine()
	if err != nil {
		log.Fatal(err)
	}
	pluginSecret := os.Getenv("PI_PLATFORM_PLUGIN_SECRET")
	if pluginSecret == "" {
		pluginSecret = "dev-secret"
	}
	broker := authbroker.New(pluginSecret, redactor)

	proxy, err := localauthproxy.New(*upstream, getState)
	if err != nil {
		log.Fatal(err)
	}

	proxyLn, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *proxyPort))
	if err != nil {
		log.Fatal(err)
	}
	actualPort := proxyLn.Addr().(*net.TCPAddr).Port

	brokerLn, err := net.Listen("unix", filepath.Join(runDir, "broker.sock"))
	if err != nil {
		log.Fatal(err)
	}
	_ = os.Chmod(filepath.Join(runDir, "broker.sock"), 0o600)

	log.Printf("layer-1 launcher skeleton up")
	log.Printf("  platform-api: %s", *platformBase)
	log.Printf("  local auth proxy (browser entry): http://127.0.0.1:%d", actualPort)
	log.Printf("  broker socket: %s (plugin secret via env)", brokerLn.Addr())
	log.Printf("  upstream pi-web: %s", *upstream)

	ticket, _ := proxy.IssueTicket()
	log.Printf("  demo ticket URL: http://127.0.0.1:%d/auth/exchange?ticket=%s", actualPort, ticket)

	go func() {
		_ = http.Serve(brokerLn, broker)
	}()

	// Keep the auth state machine ticking: demo transitions UNAUTHENTICATED -> READY
	// after 3s so the proxy gate can be exercised locally without a full login.
	go func() {
		time.Sleep(3 * time.Second)
		state = protocol.AuthReady
		broker.SetSession(state, "")
		broker.Publish(authbroker.ControlEvent{Type: "control.state", Payload: map[string]any{"state": string(state)}})
	}()

	server := &http.Server{Handler: proxy}
	log.Fatal(server.Serve(proxyLn))
}
