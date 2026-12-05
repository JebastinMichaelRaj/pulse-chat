'use strict';
// Creates pulse-chat.zip in the project's parent folder, excluding node_modules, .env and old archives.
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');

const root = path.resolve(__dirname, '..');
const out = path.join(path.dirname(root), 'pulse-chat.zip');
const output = fs.createWriteStream(out);
const archive = archiver('zip', { zlib: { level: 9 } });

output.on('close', () => console.log(`Created ${out} (${archive.pointer()} bytes)`));
archive.on('error', (err) => { console.error(err); process.exit(1); });
archive.pipe(output);
archive.glob('**/*', { cwd: root, dot: true, ignore: ['node_modules/**', '.env', '*.zip', '.git/**'] }, { prefix: 'pulse-chat' });
archive.finalize();
