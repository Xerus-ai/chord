/**
 * How teammates learn that the agent waits on a question (devstation-eu3h.3):
 * the question rides the permission-request row, which the server already
 * takes, under this tool name with nothing to answer. The row carries none of
 * the question's text, so a secret question cannot reach the cloud.
 */
export const QUESTION_NOTICE_TOOL = 'AskUserQuestion';

/** A real permission request of the same tool name has options to pick from. */
export function isQuestionNotice(request: {
  tool_name: string;
  options: readonly unknown[];
}): boolean {
  return request.tool_name === QUESTION_NOTICE_TOOL && request.options.length === 0;
}
