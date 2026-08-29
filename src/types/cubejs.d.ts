declare module 'cubejs' {
  export default class Cube {
    constructor();
    static random(): Cube;
    static inverse(moves: string): string;
    static fromString(str: string): Cube;
    static initSolver(): void;
    static scramble(): string;
    solve(maxDepth?: number): string;
    asString(): string;
    move(moves: string): Cube;
    clone(): Cube;
  }
}
