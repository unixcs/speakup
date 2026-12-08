package mp3

import (
	"encoding/binary"
	"errors"
	"math"
	"testing"
)

// minimalFrame builds one MPEG1 Layer III frame: 128 kbps, 44.1 kHz, no padding.
// Frame length = 144*128000/44100 = 417 bytes.
func minimalFrame() []byte {
	const frameLen = 417
	f := make([]byte, frameLen)
	f[0] = 0xFF
	f[1] = 0xFB
	f[2] = 0x90
	f[3] = 0x00
	return f
}

func TestSecondsCBR(t *testing.T) {
	frames := 100
	data := make([]byte, 0, frames*417)
	for i := 0; i < frames; i++ {
		data = append(data, minimalFrame()...)
	}
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := float64(frames) * 1152 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f", got, want)
	}
}

func TestSecondsWithID3(t *testing.T) {
	id3 := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, 0} // 10-byte header, zero payload
	data := append([]byte{}, id3...)
	for i := 0; i < 10; i++ {
		data = append(data, minimalFrame()...)
	}
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := float64(10) * 1152 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f", got, want)
	}
}

func TestSecondsXingHeader(t *testing.T) {
	const declared = 203
	const real = 200
	first := minimalFrame()
	copy(first[36:], []byte("Xing"))
	binary.BigEndian.PutUint32(first[40:44], 1)        // frames flag
	binary.BigEndian.PutUint32(first[44:48], declared) // declared frame count
	data := append([]byte{}, first...)
	// 200 real frames, then 3 frames worth of padding: the frame walker stops at
	// the padding, but the (plausible) Xing count must still win.
	for i := 0; i < real; i++ {
		data = append(data, minimalFrame()...)
	}
	data = append(data, make([]byte, (declared-real)*417)...)
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := float64(declared) * 1152 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f", got, want)
	}
}

func TestSecondsVBRIHeader(t *testing.T) {
	const declared = 150
	const real = 147
	first := minimalFrame()
	copy(first[36:], []byte("VBRI"))
	binary.BigEndian.PutUint32(first[50:54], declared) // VBRI frames at tag+14
	data := append([]byte{}, first...)
	for i := 0; i < real; i++ {
		data = append(data, minimalFrame()...)
	}
	data = append(data, make([]byte, (declared-real)*417)...)
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := float64(declared) * 1152 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f", got, want)
	}
}

// A forged frame count that cannot fit in the payload must be ignored and the
// stream measured frame by frame instead (P1-2a).
func TestSecondsIgnoresImpossibleXingCount(t *testing.T) {
	first := minimalFrame()
	copy(first[36:], []byte("Xing"))
	binary.BigEndian.PutUint32(first[40:44], 1)   // frames flag
	binary.BigEndian.PutUint32(first[44:48], 300) // ~7.8s claimed from 3 frames
	data := []byte{}
	data = append(data, first...)
	data = append(data, minimalFrame()...)
	data = append(data, minimalFrame()...)
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := 3 * 1152.0 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f (frame scan)", got, want)
	}
}

func TestSecondsIgnoresImpossibleVBRICount(t *testing.T) {
	first := minimalFrame()
	copy(first[36:], []byte("VBRI"))
	binary.BigEndian.PutUint32(first[50:54], 100000)
	data := []byte{}
	data = append(data, first...)
	data = append(data, minimalFrame()...)
	got, err := Seconds(data)
	if err != nil {
		t.Fatalf("Seconds: %v", err)
	}
	want := 2 * 1152.0 / 44100
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("duration = %.4f, want %.4f (frame scan)", got, want)
	}
}

func TestSecondsNoFrame(t *testing.T) {
	if _, err := Seconds([]byte("not an mp3 file at all")); !errors.Is(err, ErrNoFrame) {
		t.Fatalf("err = %v, want ErrNoFrame", err)
	}
}

func TestEstimate48kbps(t *testing.T) {
	// 60 seconds at 48 kbps = 360000 bytes.
	if got := Estimate48kbps(360000); math.Abs(got-60) > 0.001 {
		t.Fatalf("estimate = %v, want 60", got)
	}
	if got := Estimate48kbps(0); got != 0 {
		t.Fatalf("estimate(0) = %v", got)
	}
}
