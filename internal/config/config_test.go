package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func cleanEnv(t *testing.T) {
	t.Helper()
	for _, k := range []string{"ADDR", "DATA_DIR", "PASSPHRASE", "PASSPHRASE_FILE", "MAX_FILE_SIZE", "CLEANUP_INTERVAL", "UPLOAD_TIMEOUT"} {
		t.Setenv("TRANSFER_"+k, "")
	}
}

func TestMissingPassphrase(t *testing.T) {
	cleanEnv(t)
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "PASSPHRASE") {
		t.Fatalf("expected clear missing passphrase error, got %v", err)
	}
}

func TestSecretFileAndLimits(t *testing.T) {
	cleanEnv(t)
	path := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(path, []byte("  keep spaces  \r\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRANSFER_PASSPHRASE_FILE", path)
	c, err := Load()
	if err != nil || c.Passphrase != "  keep spaces  " || c.MaxFileSize != 5<<30 {
		t.Fatalf("unexpected configuration: %#v, %v", c, err)
	}
	t.Setenv("TRANSFER_PASSPHRASE", "conflict")
	if _, err := Load(); err == nil {
		t.Fatal("accepted conflicting secret sources")
	}
	t.Setenv("TRANSFER_PASSPHRASE_FILE", "")
	for _, value := range []string{"0", "-1", "5GB", "1099511627777"} {
		t.Setenv("TRANSFER_MAX_FILE_SIZE", value)
		if _, err := Load(); err == nil {
			t.Fatalf("accepted invalid limit %q", value)
		}
	}
}
