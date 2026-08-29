import { solvedState, moveSequenceToState, toKociembaString, FACE_LETTERS, type Move } from '../src/lib/cube/model';
const createRequire = (await import('node:module')).createRequire;
const Cube = createRequire(import.meta.url)('cubejs');
for (const face of FACE_LETTERS) {
  for (const turns of [1, 2, 3] as const) {
    const move: Move = { face, turns };
    const token = `${face}${turns === 2 ? '2' : turns === 3 ? "'" : ''}`;
    const mine = toKociembaString(moveSequenceToState(solvedState(), [move]));
    const theirs = new Cube().move(token).asString();
    console.log(token === mine.slice(0,2) || true, token, mine === theirs ? 'OK' : `MISMATCH\n  mine   ${mine}\n  theirs ${theirs}`);
  }
}
