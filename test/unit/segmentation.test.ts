import { describe, expect, it } from 'vite-plus/test';
import { segmentSentences } from '../../src/core/segmentation.js';

function slices(text: string, offset = 0): string[] {
  return segmentSentences(text, offset).map((range) =>
    text.slice(range.start - offset, range.end - offset),
  );
}

describe('sentence segmentation (sentence-splitter)', () => {
  it('splits terminators and preserves trimmed source ranges', () => {
    const text = 'First sentence.  Second!\nThird?';
    expect(slices(text)).toEqual(['First sentence.', 'Second!', 'Third?']);
    expect(segmentSentences(text, 100)).toEqual([
      { start: 100, end: 115 },
      { start: 117, end: 124 },
      { start: 125, end: 131 },
    ]);
  });

  it('keeps bounded technical abbreviations inside a sentence', () => {
    expect(slices('Use e.g. this option. Then continue.')).toEqual([
      'Use e.g. this option.',
      'Then continue.',
    ]);
  });

  it.each(['Stop. Restart.', 'Touch. Restart.', 'Start. Restart.', 'Piano. Restart.'])(
    'does not read an ordinary word suffix as an abbreviation: %s',
    (text) => {
      expect(slices(text)).toEqual([text.slice(0, text.indexOf(' Restart.')), 'Restart.']);
    },
  );

  it('distinguishes an internal acronym from a sentence-final acronym', () => {
    expect(slices('The U.S. Department issued it.')).toEqual(['The U.S. Department issued it.']);
    expect(slices('It applies in the U.S. Restart the server.')).toEqual([
      'It applies in the U.S.',
      'Restart the server.',
    ]);
  });

  it('preserves CRLF offsets', () => {
    const text = 'One.\r\nTwo.';
    expect(segmentSentences(text)).toEqual([
      { start: 0, end: 4 },
      { start: 6, end: 10 },
    ]);
  });

  it('ends a sentence after a single capital letter when the next sentence starts', () => {
    expect(slices('Press key A. Then press key B.')).toEqual(['Press key A.', 'Then press key B.']);
  });

  it('keeps a middle initial inside a name', () => {
    expect(slices('Ask Benjamin D. Lee for access.')).toEqual(['Ask Benjamin D. Lee for access.']);
  });

  it.each([
    'Contact Dr. Smith for access.',
    'Ask Mr. Jones, Mrs. Jones or Ms. Lee.',
    'Ask Prof. Lee for the key.',
  ])('keeps a title abbreviation before a name: %s', (text) => {
    expect(slices(text)).toEqual([text]);
  });

  it.each([
    'Acme Inc. supplies the pump.',
    'Acme Ltd. supplies the pump.',
    'Use a tool, e.g. a wrench.',
    'e.g. use a wrench.',
    'Use the main tool, i.e. the wrench.',
    'Add bolts, nuts, etc. to the kit.',
    'Use part no. 5 for the seal.',
  ])('keeps an abbreviation before a lower-case word or number: %s', (text) => {
    expect(slices(text)).toEqual([text]);
  });

  it.each([
    ['The answer is no. Close the valve.', ['The answer is no.', 'Close the valve.']],
    [
      'The pump is made by Acme Inc. Close the valve.',
      ['The pump is made by Acme Inc.', 'Close the valve.'],
    ],
    ['Add bolts, nuts, etc. Close the kit.', ['Add bolts, nuts, etc.', 'Close the kit.']],
  ])('ends a sentence at an abbreviation before a capital letter: %s', (text, expected) => {
    expect(slices(text)).toEqual(expected);
  });

  // Cases from the second review of PR #132. The hand-written splitter got each one wrong.
  it.each([
    'Run the backup at 9 a.m. every day.',
    'Ship the unit to the U.S. and wait for approval.',
    'Set the label text to "Stop. Do not open." before you ship the unit.',
    'Set the label (see "Stop. Do not open.") before you ship the unit.',
  ])('keeps a dotted initialism or a quoted sentence inside one sentence: %s', (text) => {
    expect(slices(text)).toEqual([text]);
  });

  it('returns unterminated prose as one sentence', () => {
    expect(slices('No final terminator')).toEqual(['No final terminator']);
  });
});
