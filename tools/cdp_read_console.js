// Quick CDP console log reader
// Usage: node cdp_read_console.js <ws_url> [timeout_seconds]

const WebSocket = require('ws');
const wsUrl = process.argv[2];
const timeout = (parseInt(process.argv[3]) || 10) * 1000;

if (!wsUrl) {
  console.error('Usage: node cdp_read_console.js <ws_url> [timeout_seconds]');
  process.exit(1);
}

const ws = new WebSocket(wsUrl);
let msgId = 1;
const logs = [];

ws.on('open', () => {
  // Enable Runtime events to capture console output
  ws.send(JSON.stringify({ id: msgId++, method: 'Runtime.enable' }));
  // Enable Log domain for stderr/browser logs
  ws.send(JSON.stringify({ id: msgId++, method: 'Log.enable' }));
  
  // Also evaluate to get any existing console messages
  ws.send(JSON.stringify({
    id: msgId++,
    method: 'Runtime.evaluate',
    params: { expression: 'document.title' }
  }));
  
  setTimeout(() => {
    // Print collected logs
    console.log(`=== Collected ${logs.length} log entries ===`);
    for (const log of logs) {
      console.log(log);
    }
    ws.close();
    process.exit(0);
  }, timeout);
});

ws.on('message', (data) => {
  const msg = JSON.parse(data);
  
  if (msg.method === 'Runtime.consoleAPICalled') {
    const args = (msg.params.args || []).map(a => a.value || a.description || '').join(' ');
    const type = msg.params.type || 'log';
    logs.push(`[console.${type}] ${args}`);
  }
  
  if (msg.method === 'Log.entryAdded') {
    const entry = msg.params.entry;
    logs.push(`[${entry.level}] ${entry.text}`);
  }
  
  // Print result of Runtime.evaluate
  if (msg.id === 3 && msg.result) {
    console.log(`Page title: ${msg.result.result?.value}`);
  }
});

ws.on('error', (err) => {
  console.error('WebSocket error:', err.message);
  process.exit(1);
});
