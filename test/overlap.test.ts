import { describe, expect, it } from 'vitest';
import { alignHalves, findOverlap, shelfOrderKey } from '../src/shared/overlap';

describe('findOverlap', () => {
  const left = ['Matilda', 'The BFG', 'The Twits', 'Wonder', 'Holes'];

  it('finds the books both photos share', () => {
    expect(findOverlap(left, ['Wonder', 'Holes', 'Coraline', 'Stig of the Dump'])).toBe(2);
    expect(findOverlap(left, ['Holes', 'Coraline'])).toBe(1);
    expect(findOverlap(left, ['The Twits', 'Wonder', 'Holes', 'Coraline'])).toBe(3);
  });

  it('tolerates small misreadings and blank spines', () => {
    expect(findOverlap(left, ['Wondr', 'Holes', 'Coraline'])).toBe(2);
    expect(findOverlap(['A Book', 'Matilda', null, 'Holes'], ['Matilda', '', 'Holes', 'Coraline'])).toBe(3);
  });

  it('finds no overlap when the photos do not share books', () => {
    expect(findOverlap(left, ['Coraline', 'Stig of the Dump'])).toBe(0);
    expect(findOverlap(left, [])).toBe(0);
    expect(findOverlap([null, null], [null, null])).toBe(0); // nothing readable to go on
  });

  it('does not merge two real copies that are not at the seam', () => {
    // A second Matilda starts the right part, but the left part ends with Holes, not Matilda.
    expect(findOverlap(left, ['Matilda', 'Coraline'])).toBe(0);
  });

  it('allows one misread in a longer overlap, but not in a short one', () => {
    expect(findOverlap(['x', 'Alpha', 'Bravo', 'Charlie', 'Delta'], ['Alpha', 'Bravo', 'Chocolate', 'Delta', 'Echo'])).toBe(4);
    expect(findOverlap(['x', 'Alpha', 'Bravo'], ['Alpha', 'Banana', 'Echo'])).toBe(0);
  });
});

describe('shelfOrderKey', () => {
  it('orders the left part before the right part', () => {
    expect(shelfOrderKey('left', 0.95)).toBeLessThan(shelfOrderKey('right', 0.05));
    expect(shelfOrderKey('whole', 0.3)).toBe(0.3);
    expect(shelfOrderKey(null, 0.7)).toBe(0.7);
  });
});

describe('alignHalves on a real shelf', () => {
  it('finds a six-book overlap even when the photos disagree past it', () => {
    // From the Counter Shelf: the left photo carries on past The Big Cheese with two spines the
    // right photo reads differently.
    const left = ['The Friend Ship', 'Counting on Katherine', 'Grace Goes to Washington', 'The Cool Bean', 'Llama Llama Time to Share',
      'Shark Lady', 'Dinosaur Lady', 'The Big Cheese', 'The Human Body', 'Butterfly Child'];
    const right = ['Grace Goes to Washington', 'The Cool Bean', 'Llama Llama Time to Share', 'Shark lady', 'Dinosaur Lady', 'The Big Cheese',
      'What Do You Do with an Idea?', "Bruce's Big Storm", "Farmer Eva's Green Garden Life", 'The Snail and the Whale'];
    expect(alignHalves(left, right)).toEqual([[2, 0], [3, 1], [4, 2], [5, 3], [6, 4], [7, 5]]);
  });

  it('counts a misread book between agreeing ones as the same book', () => {
    expect(alignHalves(['A', 'Matilda', 'The BFG', 'Holes'], ['Matilda', 'The B.F.G. Giant', 'Holes', 'Z'])).toEqual([[1, 0], [2, 1], [3, 2]]);
  });
});
