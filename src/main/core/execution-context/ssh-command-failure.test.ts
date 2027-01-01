import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { Client, Server, utils } from 'ssh2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SshClientProxy } from '@main/core/ssh/ssh-client-proxy';
import { posixBash } from './_testing/posix-bash';
import { SshExecutionContext } from './ssh-execution-context';

/** A real SSH server on this machine that runs each command in bash, as a remote host does. */
function startSshServer(): Server {
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  return new Server({ hostKeys: [hostKey] }, (connection) => {
    connection.on('error', () => {});
    connection.on('authentication', (auth) => auth.accept());
    connection.on('session', (accept) => {
      accept().on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec();
        const child = spawn(posixBash(), ['-c', info.command], { stdio: 'pipe' });
        child.stdout.on('data', (data: Buffer) => stream.write(data));
        child.stderr.on('data', (data: Buffer) => stream.stderr.write(data));
        child.on('close', (code) => {
          stream.exit(code ?? 0);
          stream.end();
        });
      });
    });
  });
}

describe('a command that fails over SSH', () => {
  const client = new Client();
  let server: Server;

  beforeAll(async () => {
    server = startSshServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve).once('error', reject);
      const { port } = server.address() as AddressInfo;
      client.connect({ host: '127.0.0.1', port, username: 'test', password: 'test' });
    });
  });

  afterAll(async () => {
    client.end();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  // git answers "no upstream" with exit code 1 and a real failure with 128. Without the code, a
  // pull on a remote project would show the first as the second.
  it('rejects with the exit code, as a local one does', async () => {
    const proxy = new SshClientProxy();
    proxy.update(client);
    const context = new SshExecutionContext(proxy);
    await expect(context.exec('sh', ['-c', 'echo why >&2; exit 3'])).rejects.toMatchObject({
      code: 3,
      stderr: 'why\n',
    });
  });
});
