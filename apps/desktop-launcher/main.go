package main

import (
	"fmt"
	"log"
	"os"

	"pi/packages/redaction"
)

func main() {
	fmt.Println("pi desktop launcher skeleton")
	fmt.Println("modules wired: single-instance / auth-manager / auth-broker / control-ws / process-supervisor / tunnel-manager / auto-updater")

	eng, err := redaction.NewDefaultEngine()
	if err != nil {
		log.Fatalf("init redaction engine: %v", err)
	}
	for _, p := range []string{"/Users/dev/.pi/agent/auth.json", "/Users/dev/Desktop/prototype.png"} {
		fmt.Printf("  path %-45s blocked=%v\n", p, eng.IsPathBlocked(p))
	}

	// Keep placeholder for single-instance lock etc.
	_ = os.Getenv("HOME")
}
