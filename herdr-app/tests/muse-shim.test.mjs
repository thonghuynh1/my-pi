import test from 'node:test';
import assert from 'node:assert/strict';
import { withStatusHooks, STATUS_HOOKS } from '../muse-shim/muse-herdr.mjs';
import { pathWith, pathWithout } from '../muse-shim/install.mjs';

const hookCommand = (event, state) => `C:/t/${event}.cmd ${state}`;
const hooksOf = (args) => JSON.parse(args[args.indexOf('-c') + 1].slice('hooks='.length));

test('adds one hooks flag when the caller passed none', () => {
  const args = withStatusHooks(['--yolo', 'hi'], hookCommand);
  assert.equal(args.filter((a) => a === '-c').length, 1);
  assert.deepEqual(args.slice(2), ['--yolo', 'hi']);
  assert.deepEqual(Object.keys(hooksOf(args)), Object.keys(STATUS_HOOKS));
});

test("keeps tstack's hooks first and adds status hooks in the same flag", () => {
  const tstack = { Stop: [{ hooks: [{ type: 'command', command: 'C:/r/tstack-hook-Stop.cmd', timeout: 120 }] }] };
  const args = withStatusHooks(['exec', '-c', `hooks=${JSON.stringify(tstack)}`, '--yolo'], hookCommand);
  assert.equal(args.filter((a) => a === '-c').length, 1);
  assert.equal(args[0], 'exec');
  const stop = hooksOf(args).Stop.map((group) => group.hooks[0].command);
  assert.deepEqual(stop, ['C:/r/tstack-hook-Stop.cmd', 'C:/t/Stop.cmd done']);
});

test('puts a new hooks flag after the exec subcommand', () => {
  const args = withStatusHooks(['exec', 'do it'], hookCommand);
  assert.deepEqual([args[0], args[1], args.at(-1)], ['exec', '-c', 'do it']);
});

test('PATH edits put the shim first once and remove it cleanly', () => {
  const entries = ['C:\\pnpm', 'C:\\Users\\A\\.muse-herdr', 'C:\\muse'];
  assert.deepEqual(pathWith(entries, 'C:\\Users\\A\\.muse-herdr'), ['C:\\Users\\A\\.muse-herdr', 'C:\\pnpm', 'C:\\muse']);
  assert.deepEqual(pathWithout(entries, 'c:\\users\\a\\.MUSE-HERDR'), ['C:\\pnpm', 'C:\\muse']);
});
