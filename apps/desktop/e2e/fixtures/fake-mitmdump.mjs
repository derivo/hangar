// A fake `mitmdump` for the proxy bay's UI test (roadmap step 5): it answers every command of
// the bay, writes the ports it was asked to listen on to `<dir>/listens`, and passes every line
// the test sends to the port in `<dir>/control` on as addon events. No proxy, no traffic.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const dir = process.argv[2];
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const control = createServer((socket) =>
  createInterface({ input: socket }).on('line', (line) => process.stdout.write(`${line}\n`)),
);
control.listen(0, '127.0.0.1', () => {
  writeFileSync(join(dir, 'control'), String(control.address().port));
  out({ type: 'hello', version: '12.3.1' });
});

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const command = JSON.parse(line);
    if (command.op === 'listen') appendFileSync(join(dir, 'listens'), `${command.port}\n`);
    out({ type: 'reply', id: command.id, ok: true });
  })
  // Like the addon: the bay is gone.
  .on('close', () => process.exit(0));
