// Package mp3 implements a small MPEG audio frame walker used to measure the
// real duration of uploaded recordings. It supports CBR/VBR streams and reads
// Xing/Info and VBRI headers when present.
package mp3

import (
	"encoding/binary"
	"errors"
	"math"
)

// ErrNoFrame is returned when the payload contains no parseable MPEG frame.
var ErrNoFrame = errors.New("mp3: no valid frame found")

// Estimate48kbps estimates duration in seconds for a payload whose frames
// could not be parsed, assuming a 48 kbps MP3 stream.
func Estimate48kbps(size int64) float64 {
	if size <= 0 {
		return 0
	}
	return float64(size*8) / 48000.0
}

type header struct {
	mpegVersion   int // 1, 2, or 25 (MPEG 2.5)
	layer         int // 1, 2, 3
	bitrateKbps   int
	sampleRate    int
	padding       int
	mono          bool
	frameLen      int
	samplesPerFrm int
}

var bitrateV1 = map[int][15]int{
	1: {0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448},
	2: {0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384},
	3: {0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320},
}

var bitrateV2 = map[int][15]int{
	1: {0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256},
	2: {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160},
	3: {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160},
}

var sampleRates = map[int][3]int{
	1:  {44100, 48000, 32000},
	2:  {22050, 24000, 16000},
	25: {11025, 12000, 8000},
}

func parseHeader(b []byte) (header, bool) {
	var h header
	if len(b) < 4 {
		return h, false
	}
	if b[0] != 0xFF || b[1]&0xE0 != 0xE0 {
		return h, false
	}
	verBits := int(b[1]>>3) & 0x03
	switch verBits {
	case 3:
		h.mpegVersion = 1
	case 2:
		h.mpegVersion = 2
	case 0:
		h.mpegVersion = 25
	default:
		return h, false
	}
	layerBits := int(b[1]>>1) & 0x03
	switch layerBits {
	case 3:
		h.layer = 1
	case 2:
		h.layer = 2
	case 1:
		h.layer = 3
	default:
		return h, false
	}
	brIdx := int(b[2]>>4) & 0x0F
	if brIdx == 0 || brIdx == 15 {
		return h, false
	}
	srIdx := int(b[2]>>2) & 0x03
	if srIdx == 3 {
		return h, false
	}
	h.padding = int(b[2]>>1) & 0x01
	h.mono = int(b[3]>>6) == 3

	table := bitrateV1
	if h.mpegVersion != 1 {
		table = bitrateV2
	}
	h.bitrateKbps = table[h.layer][brIdx]
	h.sampleRate = sampleRates[h.mpegVersion][srIdx]
	if h.bitrateKbps <= 0 || h.sampleRate <= 0 {
		return h, false
	}

	switch h.layer {
	case 1:
		h.frameLen = (12*h.bitrateKbps*1000/h.sampleRate + h.padding) * 4
		h.samplesPerFrm = 384
	case 2:
		h.frameLen = 144*h.bitrateKbps*1000/h.sampleRate + h.padding
		h.samplesPerFrm = 1152
	case 3:
		if h.mpegVersion == 1 {
			h.frameLen = 144*h.bitrateKbps*1000/h.sampleRate + h.padding
			h.samplesPerFrm = 1152
		} else {
			h.frameLen = 72*h.bitrateKbps*1000/h.sampleRate + h.padding
			h.samplesPerFrm = 576
		}
	}
	if h.frameLen < 4 {
		return h, false
	}
	return h, true
}

func skipID3v2(data []byte) int {
	off := 0
	for off+10 <= len(data) && string(data[off:off+3]) == "ID3" {
		size := int(data[off+6]&0x7F)<<21 | int(data[off+7]&0x7F)<<14 |
			int(data[off+8]&0x7F)<<7 | int(data[off+9]&0x7F)
		footer := 0
		if data[off+5]&0x10 != 0 {
			footer = 10
		}
		next := off + 10 + size + footer
		if next <= off || next > len(data) {
			return off
		}
		off = next
	}
	return off
}

func findFirstFrame(data []byte, start int) (int, header, bool) {
	for i := start; i+4 <= len(data); i++ {
		if data[i] != 0xFF || data[i+1]&0xE0 != 0xE0 {
			continue
		}
		if h, ok := parseHeader(data[i:]); ok {
			return i, h, true
		}
	}
	return 0, header{}, false
}

// frameCountFromHeaders looks for Xing/Info or VBRI headers inside the first
// frame and returns the declared frame count, if any.
func frameCountFromHeaders(frame []byte, h header) (int, bool) {
	limit := h.frameLen
	if limit > len(frame) {
		limit = len(frame)
	}
	buf := frame[:limit]
	// Search a little beyond the first frame too: some encoders pad tags.
	searchEnd := limit
	if searchEnd < 160 && len(frame) > searchEnd {
		searchEnd = min(len(frame), 160)
	}
	buf = frame[:searchEnd]

	if idx := indexTag(buf, []byte("Xing")); idx >= 0 {
		if cnt, ok := parseXing(buf[idx:]); ok {
			return cnt, true
		}
	}
	if idx := indexTag(buf, []byte("Info")); idx >= 0 {
		if cnt, ok := parseXing(buf[idx:]); ok {
			return cnt, true
		}
	}
	if idx := indexTag(buf, []byte("VBRI")); idx >= 0 {
		if len(buf) >= idx+18 {
			cnt := int(binary.BigEndian.Uint32(buf[idx+14 : idx+18]))
			if cnt > 0 {
				return cnt, true
			}
		}
	}
	return 0, false
}

func indexTag(buf, tag []byte) int {
	for i := 0; i+len(tag) <= len(buf); i++ {
		if string(buf[i:i+len(tag)]) == string(tag) {
			return i
		}
	}
	return -1
}

func parseXing(b []byte) (int, bool) {
	if len(b) < 8 {
		return 0, false
	}
	flags := binary.BigEndian.Uint32(b[4:8])
	if flags&0x01 == 0 {
		return 0, false
	}
	if len(b) < 12 {
		return 0, false
	}
	cnt := int(binary.BigEndian.Uint32(b[8:12]))
	if cnt <= 0 {
		return 0, false
	}
	return cnt, true
}

// Seconds parses the MPEG stream and returns its duration in seconds.
func Seconds(data []byte) (float64, error) {
	start := skipID3v2(data)
	pos, first, ok := findFirstFrame(data, start)
	if !ok {
		return 0, ErrNoFrame
	}
	if cnt, ok := frameCountFromHeaders(data[pos:], first); ok {
		// Cross-check the declared frame count against the payload size: a
		// forged Xing/VBRI header must not be able to inflate the duration.
		// frames*frameLen cannot exceed the bytes actually present (5% slack
		// for the header frame and encoder padding).
		if float64(cnt)*float64(first.frameLen) <= float64(len(data)-pos)*1.05 {
			return float64(cnt) * float64(first.samplesPerFrm) / float64(first.sampleRate), nil
		}
	}

	frames := 0
	rate := first.sampleRate
	for pos+4 <= len(data) {
		h, ok := parseHeader(data[pos:])
		if !ok {
			break
		}
		if pos+h.frameLen > len(data) {
			break
		}
		if rate == 0 {
			rate = h.sampleRate
		}
		frames++
		pos += h.frameLen
	}
	if frames == 0 || rate == 0 {
		return 0, ErrNoFrame
	}
	return float64(frames) * float64(first.samplesPerFrm) / float64(rate), nil
}

// Clamp rounds and clamps a duration to a sane integer second value.
func Clamp(seconds float64) int {
	if math.IsNaN(seconds) || seconds < 0 {
		return 0
	}
	return int(math.Round(seconds))
}
