#!/usr/bin/env python3
"""生成 N 秒静音 MP3（合法帧头+零载荷，供服务端 mp3.Duration 解析）。"""
import sys, struct

def frame_header(bitrate_kbps=128, sample_hz=44100):
    # MPEG1 Layer3, no padding: 0xFFE 1 01 (sync+version+layer), bitrate idx, samplerate idx
    br_idx = {128: 9, 48: 3, 64: 5, 32: 1}.get(bitrate_kbps, 9)  # MPEG1 L3 码率表
    sr_idx = 0  # 44100
    b = bytes([0xFF, 0xFB, (br_idx << 4) | (sr_idx << 2), 0x00])
    return b

def frame_size(bitrate_kbps, sample_hz=44100):
    # MPEG1 Layer3: 144 * bitrate / samplerate（±padding）
    return 144 * bitrate_kbps * 1000 // sample_hz

def gen(seconds, path, bitrate=128):
    size = frame_size(bitrate)
    hdr = frame_header(bitrate)
    n = int(seconds * bitrate * 1000 // 8) // size
    with open(path, 'wb') as f:
        f.write(b'\x00' * 0)  # no ID3
        f.write(hdr + b'\x00' * (size - len(hdr)))
        f.write((hdr + b'\x00' * (size - len(hdr))) * (n - 1))

if __name__ == '__main__':
    secs = float(sys.argv[1]); path = sys.argv[2]
    br = int(sys.argv[3]) if len(sys.argv) > 3 else 128
    gen(secs, path, br)
