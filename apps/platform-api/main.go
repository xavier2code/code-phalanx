package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"time"

	"pi/packages/protocol"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	addr := os.Getenv("LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}

	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": "platform-api"})
	})

	mux.HandleFunc("GET /api/v1/meta/protocol", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]json.RawMessage{
			"errors":        protocol.ErrorsSchemaJSON,
			"stateMachines": protocol.StateMachinesSchemaJSON,
			"controlEvents": protocol.ControlWSEventsSchemaJSON,
		})
	})

	// POST /api/v1/requirements/{id}/transition  { "from": "...", "to": "..." }
	mux.HandleFunc("POST /api/v1/requirements/{id}/transition", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			From protocol.RequirementStatus `json:"from"`
			To   protocol.RequirementStatus `json:"to"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "invalid body")
			return
		}
		if !protocol.CanTransitionRequirement(body.From, body.To) {
			protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict, "illegal requirement transition "+string(body.From)+" -> "+string(body.To))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"requirementId": r.PathValue("id"),
			"status":        body.To,
			"transitionedAt": time.Now().UTC(),
		})
	})

	server := &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("platform-api listening on %s", addr)
	log.Fatal(server.ListenAndServe())
}
