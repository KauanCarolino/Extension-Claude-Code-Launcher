'use strict';
// Gera media/icon.png (256x256), o ícone de listagem da extensão. Sem dependências: o desenho é
// rasterizado aqui e gravado como PNG, para que o arquivo possa ser refeito e conferido.
// Uso: node scripts/build-icon.cjs [destino.png]

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 256;
const UNITS = 28; // mesma grade de media/icon.svg
const SAMPLES = 4; // 4x4 amostras por pixel
const BACKGROUND = [0x1f, 0x23, 0x2b];
const RING = [0x6b, 0x72, 0x80];
// O roxo e o azul são os dos agentes na interface (--provider-claude e --provider-codex, media/base.css).
const CLAUDE = [0xb1, 0x80, 0xd7];
const CODEX = [0x47, 0x9c, 0xec];
const OTHER = [0x3c, 0xc8, 0xb4];
const SPARKLE = [0xf7, 0xf6, 0xf3];

function roundedRect(x, y, left, top, right, bottom, radius) {
	const dx = Math.max(left + radius - x, 0, x - (right - radius));
	const dy = Math.max(top + radius - y, 0, y - (bottom - radius));
	return x >= left && x <= right && y >= top && y <= bottom && dx * dx + dy * dy <= radius * radius;
}
function triangle(x, y, a, b, c) {
	const side = (p, q) => (x - q[0]) * (p[1] - q[1]) - (p[0] - q[0]) * (y - q[1]);
	const d1 = side(a, b), d2 = side(b, c), d3 = side(c, a);
	return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
function nearSegment(x, y, a, b, width) {
	const vx = b[0] - a[0], vy = b[1] - a[1];
	const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (y - a[1]) * vy) / (vx * vx + vy * vy)));
	return Math.hypot(x - (a[0] + t * vx), y - (a[1] + t * vy)) <= width / 2;
}
// Versão colorida do símbolo da barra de atividades: três agentes reunidos em volta do brilho da IA.
function glyphColor(x, y) {
	const dx = x - 14, dy = y - 15, radius = 8.6;
	if (Math.abs(dx) ** 0.56 + Math.abs(dy) ** 0.56 <= 5.9 ** 0.56) { return SPARKLE; }
	// Um agente a cada 120 graus, no sentido horário a partir do topo.
	const agents = [CLAUDE, OTHER, CODEX];
	const at = (degrees) => [radius * Math.sin(degrees * Math.PI / 180), -radius * Math.cos(degrees * Math.PI / 180)];
	for (let index = 0; index < 3; index += 1) {
		const [cx, cy] = at(index * 120);
		if (Math.hypot(dx - cx, dy - cy) <= 2.7) { return agents[index]; }
	}
	// Arcos entre os agentes, com respiro em volta de cada um.
	const angle = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360, local = angle % 120, index = Math.floor(angle / 120) % 3;
	const nearest = at(index * 120 + Math.max(27, Math.min(93, local)));
	return Math.hypot(dx - nearest[0], dy - nearest[1]) <= 0.55 ? RING : BACKGROUND;
}

function render() {
	const pixels = Buffer.alloc(SIZE * SIZE * 4);
	for (let py = 0; py < SIZE; py += 1) {
		for (let px = 0; px < SIZE; px += 1) {
			let inside = 0;
			const channels = [0, 0, 0];
			for (let sy = 0; sy < SAMPLES; sy += 1) {
				for (let sx = 0; sx < SAMPLES; sx += 1) {
					const x = (px + (sx + 0.5) / SAMPLES) * UNITS / SIZE, y = (py + (sy + 0.5) / SAMPLES) * UNITS / SIZE;
					if (!roundedRect(x, y, 0, 0, UNITS, UNITS, 6.2)) { continue; }
					inside += 1;
					const color = glyphColor(x, y);
					for (let channel = 0; channel < 3; channel += 1) { channels[channel] += color[channel]; }
				}
			}
			const offset = (py * SIZE + px) * 4, total = SAMPLES * SAMPLES;
			for (let channel = 0; channel < 3; channel += 1) {
				pixels[offset + channel] = inside ? Math.round(channels[channel] / inside) : 0;
			}
			pixels[offset + 3] = Math.round(255 * inside / total);
		}
	}
	return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
	let value = index;
	for (let bit = 0; bit < 8; bit += 1) { value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; }
	return value >>> 0;
});
function crc32(bytes) {
	let crc = 0xffffffff;
	for (const byte of bytes) { crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8); }
	return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]), length = Buffer.alloc(4), crc = Buffer.alloc(4);
	length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, crc]);
}
function png(pixels) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(SIZE, 0); header.writeUInt32BE(SIZE, 4);
	header[8] = 8; header[9] = 6; // 8 bits por canal, RGBA
	const rows = Buffer.alloc(SIZE * (SIZE * 4 + 1));
	for (let y = 0; y < SIZE; y += 1) { pixels.copy(rows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4); }
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
		chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { render, png, SIZE };

if (require.main === module) {
	const target = path.resolve(process.argv[2] || path.join(__dirname, '..', 'media', 'icon.png'));
	fs.writeFileSync(target, png(render()));
	console.log(`${path.relative(process.cwd(), target)}: ${SIZE}x${SIZE}`);
}
