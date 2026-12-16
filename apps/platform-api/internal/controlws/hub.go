// Package controlws provides the Control WS hub: the server->client push channel.
//
// Design notes:
//   - Implements an RFC6455 server handshake + frame parser directly, so the
//     platform-api binary stays dependency-free (no external module downloads
//     required). The desktop launcher speaks standard WebSocket.
//   - Every connection is bound to a device session ID; events are routed by SID,
//     so SESSION_REVOKED reaches exactly the device being revoked.
//   - Ping/pong keepalive and a per-connection write mutex keep frames well-formed
//     under concurrent broadcasts.
package controlws

import (
	"bufio"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"pi/packages/protocol"
)

type Client struct {
	SessionID string
	UserID    string
	conn      net.Conn
	writeMu   sync.Mutex
	closeOnce sync.Once
}

func (c *Client) close() {
	c.closeOnce.Do(func() { _ = c.conn.Close() })
}

// Send writes a single text frame (server->client, unmasked).
func (c *Client) Send(v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return writeTextFrame(c.conn, payload)
}

type Hub struct {
	mu      sync.RWMutex
	clients map[string]map[*Client]struct{} // keyed by sessionID
}

func NewHub() *Hub {
	return &Hub{clients: map[string]map[*Client]struct{}{}}
}

func (h *Hub) register(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients[c.SessionID] == nil {
		h.clients[c.SessionID] = map[*Client]struct{}{}
	}
	h.clients[c.SessionID][c] = struct{}{}
}

func (h *Hub) unregister(c *Client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if set, ok := h.clients[c.SessionID]; ok {
		delete(set, c)
		if len(set) == 0 {
			delete(h.clients, c.SessionID)
		}
	}
}

// Push delivers an event to every live connection for a given session ID.
func (h *Hub) Push(sessionID string, eventType protocol.ControlWSEventType, payload map[string]any) {
	h.mu.RLock()
	set := h.clients[sessionID]
	targets := make([]*Client, 0, len(set))
	for c := range set {
		targets = append(targets, c)
	}
	h.mu.RUnlock()

	evt := map[string]any{
		"type":      string(eventType),
		"timestamp": time.Now().UTC().Format(time.RFC3339),
		"payload":   payload,
	}
	for _, c := range targets {
		if err := c.Send(evt); err != nil {
			log.Printf("controlws: send to %s failed: %v", sessionID, err)
			h.unregister(c)
			c.close()
		}
	}
}

// BroadcastToUser pushes to all sessions of a user (used for admin kicks).
func (h *Hub) BroadcastToUser(userID string, eventType protocol.ControlWSEventType, payload map[string]any) {
	h.mu.RLock()
	targets := []*Client{}
	for _, set := range h.clients {
		for c := range set {
			if c.UserID == userID {
				targets = append(targets, c)
			}
		}
	}
	h.mu.RUnlock()
	evt := map[string]any{
		"type":      string(eventType),
		"timestamp": time.Now().UTC().Format(time.RFC3339),
		"payload":   payload,
	}
	for _, c := range targets {
		_ = c.Send(evt)
	}
}

// Handler returns an http.HandlerFunc that performs the WebSocket upgrade after
// the provided authenticator has validated the request's access token.
func (h *Hub) Handler(authenticate func(*http.Request) (sessionID, userID string, err error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sessionID, userID, err := authenticate(r)
		if err != nil {
			protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenRevoked, "control ws auth failed")
			return
		}
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
			!strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade") {
			http.Error(w, "expected websocket upgrade", http.StatusBadRequest)
			return
		}
		key := r.Header.Get("Sec-WebSocket-Key")
		if key == "" {
			http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
			return
		}
		hj, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "websocket unsupported", http.StatusInternalServerError)
			return
		}
		conn, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		accept := computeAccept(key)
		_, _ = fmt.Fprintf(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept)
		_ = rw.Flush()

		client := &Client{SessionID: sessionID, UserID: userID, conn: conn}
		h.register(client)
		log.Printf("controlws: session %s connected", sessionID)

		// Send an immediate hello so the launcher knows the channel is live.
		_ = client.Send(map[string]any{
			"type":      "HELLO",
			"timestamp": time.Now().UTC().Format(time.RFC3339),
			"payload":   map[string]any{"session_id": sessionID},
		})

		go h.readLoop(client, rw.Reader)
	}
}

func (h *Hub) readLoop(c *Client, br *bufio.Reader) {
	defer func() {
		h.unregister(c)
		c.close()
		log.Printf("controlws: session %s disconnected", c.SessionID)
	}()
	_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
	for {
		_ = c.conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		opcode, payload, err := readFrame(br)
		if err != nil {
			return
		}
		switch opcode {
		case 0x8: // close
			return
		case 0x9: // ping -> pong
			c.writeMu.Lock()
			_ = writeFrame(c.conn, 0xA, payload)
			c.writeMu.Unlock()
		case 0x1, 0x2:
			// Client->server messages are not used yet; ignore silently.
		}
	}
}

// ---- minimal RFC6455 framing ----

func computeAccept(key string) string {
	h := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	return base64.StdEncoding.EncodeToString(h[:])
}

func writeTextFrame(w io.Writer, payload []byte) error {
	return writeFrame(w, 0x1, payload)
}

func writeFrame(w io.Writer, opcode byte, payload []byte) error {
	var hdr []byte
	switch {
	case len(payload) < 126:
		hdr = []byte{0x80 | opcode, byte(len(payload))}
	case len(payload) <= 0xFFFF:
		hdr = []byte{0x80 | opcode, 126}
		var ext [2]byte
		binary.BigEndian.PutUint16(ext[:], uint16(len(payload)))
		hdr = append(hdr, ext[:]...)
	default:
		hdr = []byte{0x80 | opcode, 127}
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(len(payload)))
		hdr = append(hdr, ext[:]...)
	}
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func readFrame(br *bufio.Reader) (opcode byte, payload []byte, err error) {
	b0, err := br.ReadByte()
	if err != nil {
		return
	}
	b1, err := br.ReadByte()
	if err != nil {
		return
	}
	opcode = b0 & 0x0F
	masked := b1&0x80 != 0
	length := int64(b1 & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err = io.ReadFull(br, ext[:]); err != nil {
			return
		}
		length = int64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err = io.ReadFull(br, ext[:]); err != nil {
			return
		}
		length = int64(binary.BigEndian.Uint64(ext[:]))
	}
	if length > 1<<20 {
		err = fmt.Errorf("frame too large")
		return
	}
	var mask [4]byte
	if masked {
		if _, err = io.ReadFull(br, mask[:]); err != nil {
			return
		}
	}
	payload = make([]byte, length)
	if _, err = io.ReadFull(br, payload); err != nil {
		return
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return
}

// Compile-time reference to context so the import is retained for future use
// (e.g. graceful shutdown with context cancellation).
var _ = context.Background
