const net = require("node:net");

// Let Windows exclude reserved and already-bound ports, including Hyper-V ranges.
module.exports = function freePort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
};
