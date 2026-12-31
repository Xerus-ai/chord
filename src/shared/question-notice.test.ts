import { describe, expect, it } from 'vitest';
import { isQuestionNotice, QUESTION_NOTICE_TOOL } from './question-notice';

const allow = { optionId: 'allow', name: 'Allow', kind: 'allow_once' };

describe('isQuestionNotice', () => {
  it('is a published row of the question tool with nothing to answer', () => {
    expect(isQuestionNotice({ tool_name: QUESTION_NOTICE_TOOL, options: [] })).toBe(true);
  });

  it('leaves a permission request of the same tool name answerable', () => {
    expect(isQuestionNotice({ tool_name: QUESTION_NOTICE_TOOL, options: [allow] })).toBe(false);
  });

  it('does not take another tool without options for a question', () => {
    expect(isQuestionNotice({ tool_name: 'Bash', options: [] })).toBe(false);
  });
});
