package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"
	_ "time/tzdata"

	"github.com/daknoblo/transfer/internal/config"
	"github.com/daknoblo/transfer/internal/store"
	"github.com/daknoblo/transfer/internal/version"
	"github.com/daknoblo/transfer/internal/web"
)

func main() {
	healthcheck := flag.Bool("healthcheck", false, "Lokalen HTTP-Server prüfen")
	showVersion := flag.Bool("version", false, "Version anzeigen")
	flag.Parse()
	if *showVersion {
		fmt.Printf("transfer %s (%s, %s)\n", version.Version, version.Commit, version.Date)
		return
	}
	if *healthcheck {
		if err := checkHealth(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("Transfer konnte nicht ausgeführt werden", "error", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) (result error) {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	s, err := store.Open(cfg.DataDir, cfg.Passphrase, cfg.MaxFileSize)
	if err != nil {
		return err
	}
	cfg.Passphrase = ""
	defer func() {
		if err := s.Close(); err != nil {
			result = errors.Join(result, fmt.Errorf("Datenbank schließen: %w", err))
		} else {
			log.Info("Transfer beendet")
		}
	}()
	if err := s.Expire(time.Now()); err != nil {
		return err
	}
	handler, err := web.New(s, cfg, log)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		s.Cleanup(ctx, cfg.CleanupInterval, func(err error) {
			log.Error("Abgelaufene Einträge löschen", "error", err)
		})
	}()
	var requests sync.WaitGroup
	var admission sync.Mutex
	stopping := false
	serve := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		admission.Lock()
		if stopping {
			admission.Unlock()
			http.Error(w, "Server wird beendet", http.StatusServiceUnavailable)
			return
		}
		requests.Add(1)
		admission.Unlock()
		defer requests.Done()
		handler.ServeHTTP(w, r)
	})
	server := &http.Server{
		Addr: cfg.Addr, Handler: serve, ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout: 90 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		<-ctx.Done()
		admission.Lock()
		stopping = true
		admission.Unlock()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				log.Warn("Laufende HTTP-Anfragen nach 5s abgebrochen; Uploads können fortgesetzt werden")
			} else {
				log.Error("HTTP-Server herunterfahren", "error", err)
			}
			if err := server.Close(); err != nil {
				log.Error("HTTP-Verbindungen schließen", "error", err)
			}
		}
		// Close only interrupts sockets; handlers must finish before SQLite closes.
		requests.Wait()
	}()
	log.Info("Transfer gestartet", "version", version.Version, "addr", cfg.Addr)
	err = server.ListenAndServe()
	stop()
	<-shutdownDone
	<-cleanupDone
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func checkHealth() error {
	addr := os.Getenv("TRANSFER_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	client := &http.Client{Timeout: 3 * time.Second}
	response, err := client.Get("http://" + net.JoinHostPort(strings.Trim(host, "[]"), port) + "/healthz")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusNoContent {
		return fmt.Errorf("Healthcheck: HTTP %d", response.StatusCode)
	}
	return nil
}
