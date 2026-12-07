// Unit tests for the code-added notices (no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModelMessage } from 'ai';
import { finalizeAnswer, SAMPLE_DATA_NOTICE } from './answer.ts';

const toolTurn = (value: object): ModelMessage[] => [{
  role: 'tool',
  content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'getCardPromotions', output: { type: 'json', value: value as never } }],
}];

test('adds the sample-data notice when a tool result used sample data', () => {
  assert.equal(finalizeAnswer('Pagás ₲ 500.000.', toolTurn({ isSampleData: true })), `Pagás ₲ 500.000.\n\n${SAMPLE_DATA_NOTICE}`);
});

test('no notice without sample data or without tool calls', () => {
  assert.equal(finalizeAnswer('Hola', []), 'Hola');
  assert.equal(finalizeAnswer('Ok', toolTurn({ finalPrice: 500000 })), 'Ok');
});
