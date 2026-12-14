// preview-gateway: edge gateway for task preview environments.
//
// Responsibilities (see docs/sync-and-delivery-design.md §7.3):
//   - validate the high-entropy preview token (>=128 bit) before proxying
//   - inject X-Robots-Tag / Referrer-Policy security headers
//   - optional SSO mode switch per preview
//   - idle hibernation / TTL expiry handling
package main

import (
	"fmt"
	"os"

	"pi/packages/protocol"
)

func main() {
	fmt.Printf("preview-gateway skeleton (protocol version loaded: %d bytes)\n", len(protocol.ErrorsSchemaJSON))
	_ = os.Getenv("LISTEN_ADDR")
}
