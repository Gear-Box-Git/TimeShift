// A host in a process of its own, for tests that freeze it.
import { startServer } from '../server/host.js';

const { port } = await startServer();
console.log(`localhost:${port}`);
