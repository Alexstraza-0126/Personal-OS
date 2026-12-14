/* oxlint-disable typescript/no-require-imports */
// One matched prepare/closed handshake permits one clean relaunch. Crashes never relaunch.
function attachRestartProtocol(child, session) {
  let prepared = null, closed = null;
  const receive = packet => {
    if (packet?.session !== session || typeof packet.requestId !== 'string' || packet.requestId.length > 80) return;
    if (packet.kind === 'dev-restart:prepare' && !closed && child.connected) {
      prepared = packet.requestId;
      child.send({ kind: 'dev-restart:prepared', session, requestId: prepared }, () => {});
    } else if (packet.kind === 'dev-restart:closed' && prepared === packet.requestId) closed = prepared;
  };
  child.on('message', receive);
  return { consume: code => { child.removeListener('message', receive); return code === 0 && closed !== null; } };
}

module.exports = { attachRestartProtocol };
