package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const DefaultMaxFileSize int64 = 5 << 30
const ChunkSize int64 = 50 << 20
const MaxContentSize = 10 << 20

type Config struct {
	Addr            string
	DataDir         string
	Passphrase      string
	MaxFileSize     int64
	CleanupInterval time.Duration
	UploadTimeout   time.Duration
}

func Load() (Config, error) {
	c := Config{
		Addr:            env("TRANSFER_ADDR", ":8080"),
		DataDir:         env("TRANSFER_DATA_DIR", "/appdata"),
		MaxFileSize:     DefaultMaxFileSize,
		CleanupInterval: time.Minute,
		UploadTimeout:   15 * time.Minute,
	}
	c.Passphrase = os.Getenv("TRANSFER_PASSPHRASE")
	if path := os.Getenv("TRANSFER_PASSPHRASE_FILE"); path != "" {
		if c.Passphrase != "" {
			return c, errors.New("TRANSFER_PASSPHRASE und TRANSFER_PASSPHRASE_FILE dürfen nicht gleichzeitig gesetzt sein")
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return c, fmt.Errorf("Passphrase-Datei lesen: %w", err)
		}
		c.Passphrase = strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r")
	}
	if c.Passphrase == "" {
		return c, errors.New("TRANSFER_PASSPHRASE oder TRANSFER_PASSPHRASE_FILE muss gesetzt sein; ohne Passphrase ist kein Start möglich")
	}
	if value := os.Getenv("TRANSFER_MAX_FILE_SIZE"); value != "" {
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n <= 0 || n > 1<<40 {
			return c, errors.New("TRANSFER_MAX_FILE_SIZE muss eine Byteanzahl zwischen 1 und 1099511627776 sein")
		}
		c.MaxFileSize = n
	}
	for name, target := range map[string]*time.Duration{
		"TRANSFER_CLEANUP_INTERVAL": &c.CleanupInterval,
		"TRANSFER_UPLOAD_TIMEOUT":   &c.UploadTimeout,
	} {
		if value := os.Getenv(name); value != "" {
			d, err := time.ParseDuration(value)
			if err != nil || d < time.Second {
				return c, fmt.Errorf("%s muss eine Dauer von mindestens 1s sein", name)
			}
			*target = d
		}
	}
	return c, nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
