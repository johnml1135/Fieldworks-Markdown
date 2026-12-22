// Loads every file of one test run into this process (see test.mjs). A file that throws while loading becomes a failed
// test: Node's own shared mode drops such an error, and the rest of the file's tests with it, once the file has added one.
import { relative } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

for (const file of globalThis.fwmdTestFiles) {
  try {
    await import(pathToFileURL(file).href);
  } catch (error) {
    test(`${relative('.', file)} loads`, () => {
      throw error;
    });
  }
}
