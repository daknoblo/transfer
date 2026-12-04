package vault

import (
	"bytes"
	"crypto/sha256"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func openTestVault(t *testing.T) *Vault {
	t.Helper()
	v, err := Open(t.TempDir(), "a long test-only passphrase")
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPassphraseAndEncryptedBlob(t *testing.T) {
	dir := t.TempDir()
	v, err := Open(dir, "correct")
	if err != nil {
		t.Fatal(err)
	}
	plain := []byte("\tprivate code\r\n  ")
	sealed, err := v.Seal(plain, "test")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(sealed, plain) {
		t.Fatal("plaintext found in encrypted blob")
	}
	reopened, err := Open(dir, "correct")
	if err != nil {
		t.Fatal(err)
	}
	got, err := reopened.Open(sealed, "test")
	if err != nil || !bytes.Equal(plain, got) {
		t.Fatalf("roundtrip failed: %q, %v", got, err)
	}
	if _, err := Open(dir, "wrong"); err == nil || !strings.Contains(err.Error(), "Passphrase") {
		t.Fatalf("expected wrong passphrase rejection: %v", err)
	}
	if _, err := v.Open(sealed, "another entry"); err == nil {
		t.Fatal("accepted swapped metadata")
	}
	sealed[len(sealed)-1] ^= 1
	if _, err := v.Open(sealed, "test"); err == nil {
		t.Fatal("accepted corrupted blob")
	}
	if err := os.Remove(filepath.Join(dir, "vault.json")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "transfer.db"), []byte("existing"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir, "correct"); err == nil {
		t.Fatal("silently reinitialized an existing store")
	}
}

type patternReader struct{ remaining int64 }

func (r *patternReader) Read(b []byte) (int, error) {
	if r.remaining == 0 {
		return 0, io.EOF
	}
	n := min(int64(len(b)), r.remaining)
	for i := range b[:n] {
		b[i] = byte(i % 251)
	}
	r.remaining -= n
	return int(n), nil
}

func TestLargeStreamAndAuthentication(t *testing.T) {
	v := openTestVault(t)
	const size = 17*frameSize + 123
	var encrypted bytes.Buffer
	sourceHash := sha256.New()
	n, err := v.EncryptStream(&encrypted, io.TeeReader(&patternReader{size}, sourceHash), "file:test:chunk:0")
	if err != nil || n != size {
		t.Fatalf("encrypt stream: %d, %v", n, err)
	}
	result := sha256.New()
	n, err = v.DecryptStream(result, bytes.NewReader(encrypted.Bytes()), "file:test:chunk:0")
	if err != nil || n != size || !bytes.Equal(result.Sum(nil), sourceHash.Sum(nil)) {
		t.Fatalf("decrypt stream: %d, %v", n, err)
	}
	for name, transform := range map[string]func([]byte) []byte{
		"truncated data": func(b []byte) []byte { return b[:len(b)/2] },
		"missing final":  func(b []byte) []byte { return b[:len(b)-20] },
		"extra bytes":    func(b []byte) []byte { return append(b, 1) },
		"tampered":       func(b []byte) []byte { b[100] ^= 1; return b },
		"reordered": func(b []byte) []byte {
			frame := 4 + frameSize + 16
			a, c := 36, 36+frame
			tmp := bytes.Clone(b[a:c])
			copy(b[a:c], b[c:c+frame])
			copy(b[c:c+frame], tmp)
			return b
		},
	} {
		t.Run(name, func(t *testing.T) {
			b := transform(bytes.Clone(encrypted.Bytes()))
			if n, err := v.DecryptStream(io.Discard, bytes.NewReader(b), "file:test:chunk:0"); err == nil || n >= size {
				t.Fatal("accepted unauthenticated stream")
			}
		})
	}
	if _, err := v.DecryptStream(io.Discard, bytes.NewReader(encrypted.Bytes()), "file:other:chunk:0"); err == nil {
		t.Fatal("accepted swapped stream")
	}
}

func TestStreamBoundaries(t *testing.T) {
	v := openTestVault(t)
	for _, size := range []int{0, 1, frameSize - 1, frameSize, frameSize + 1, 2 * frameSize} {
		t.Run(strconv.Itoa(size), func(t *testing.T) {
			input := bytes.Repeat([]byte{0xab}, size)
			var encrypted, output bytes.Buffer
			if _, err := v.EncryptStream(&encrypted, bytes.NewReader(input), "boundary"); err != nil {
				t.Fatal(err)
			}
			if _, err := v.DecryptStream(&output, &encrypted, "boundary"); err != nil || !bytes.Equal(output.Bytes(), input) {
				t.Fatalf("boundary %d: %v", size, err)
			}
		})
	}
}
