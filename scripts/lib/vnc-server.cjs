const net = require('node:net');
const WIDTH = 64; const HEIGHT = 48;
/** Just enough of a VNC server (RFB 3.8, VNC password security, raw pixels), recording what the viewer sends. */
exports.vncServer = () => {
  const keys = []; const cutText = []; const sockets = []; let connections = 0; const state = { refuse: false };
  const server = net.createServer((socket) => {
    connections++; if (state.refuse) { socket.destroy(); return; } sockets.push(socket); let buffer = Buffer.alloc(0); let stage = 'version'; let sentPicture = false;
    socket.write('RFB 003.008\n');
    socket.on('error', () => {});
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        if (stage === 'version') { if (buffer.length < 12) return; buffer = buffer.subarray(12); socket.write(Buffer.from([1, 2])); stage = 'security'; continue; }
        if (stage === 'security') { if (buffer.length < 1) return; buffer = buffer.subarray(1); socket.write(Buffer.alloc(16, 7)); stage = 'response'; continue; }
        // Any answer to the challenge is accepted: the viewer's DES is noVNC's own, tested there.
        if (stage === 'response') { if (buffer.length < 16) return; buffer = buffer.subarray(16); socket.write(Buffer.alloc(4)); stage = 'init'; continue; }
        if (stage === 'init') {
          if (buffer.length < 1) return; buffer = buffer.subarray(1);
          const name = Buffer.from('Test-Mac'); const init = Buffer.alloc(24);
          init.writeUInt16BE(WIDTH, 0); init.writeUInt16BE(HEIGHT, 2); Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]).copy(init, 4); init.writeUInt32BE(name.length, 20);
          socket.write(Buffer.concat([init, name])); stage = 'messages'; continue;
        }
        if (!buffer.length) return;
        const type = buffer[0]; const size = { 0: 20, 3: 10, 4: 8, 5: 6 }[type] ?? (type === 2 ? (buffer.length >= 4 ? 4 + 4 * buffer.readUInt16BE(2) : Infinity) : type === 6 ? (buffer.length >= 8 ? 8 + buffer.readUInt32BE(4) : Infinity) : undefined);
        if (size === undefined) { socket.destroy(); return; }
        if (buffer.length < size) return;
        const message = buffer.subarray(0, size); buffer = buffer.subarray(size);
        if (type === 4) keys.push({ down: message[1] === 1, key: message.readUInt32BE(4) });
        if (type === 6) cutText.push(message.subarray(8).toString('latin1'));
        // The first request gets the whole screen in white; later ones wait, as an unchanged screen does.
        if (type === 3 && !sentPicture) {
          sentPicture = true; const header = Buffer.alloc(16); header.writeUInt16BE(1, 2); header.writeUInt16BE(WIDTH, 8); header.writeUInt16BE(HEIGHT, 10);
          socket.write(Buffer.concat([header, Buffer.alloc(WIDTH * HEIGHT * 4, 255)]));
        }
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, keys, cutText, sockets, state, connections: () => connections })));
};
