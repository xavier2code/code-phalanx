package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"pi/apps/platform-api/internal/config"
	"pi/apps/platform-api/internal/server"
)

func main() {
	cfg := config.DevDefaults()
	deps := server.New(cfg)

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           deps.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		// WriteTimeout must stay 0: Control WS connections are long-lived.
		IdleTimeout: 120 * time.Second,
	}

	go func() {
		log.Printf("platform-api listening on %s (env=%s)", cfg.ListenAddr, cfg.Env)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	log.Println("shutting down...")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
