import { createServer } from 'node:net';
import type { agentModel } from '../../src/main/ideAgentModel';

export function modelBridge(stream: typeof agentModel.stream) {
  return createServer({ allowHalfOpen: true }, client => {
    let input = '';
    client.on('error', () => client.destroy());
    client.setTimeout(35000, () => client.destroy());
    client.setEncoding('utf8');
    client.on('data', chunk => {
      input += chunk;
      if (input.length > 65536) client.destroy();
    });
    client.on('end', async () => {
      try {
        const { symbol, matches } = JSON.parse(input);
        if (typeof symbol !== 'string' || !Array.isArray(matches) || !matches.length || matches.length > 20)
          throw Error('Invalid call summary');
        const messages = [
          {
            role: 'system',
            content: '你是接口评审助手。根据调用点摘要，用一句中文建议一项参数兼容性测试。不要声称测试已执行。',
          },
          { role: 'user', content: JSON.stringify({ symbol, matches }) },
        ];
        let result = '';
        for await (const event of stream(messages, [], AbortSignal.timeout(30000))) {
          if (event.type === 'done' && result.trim()) {
            client.end(result);
            return;
          }
          if (event.type !== 'text' || result.length + event.text.length > 2000) break;
          result += event.text;
        }
      } catch {
        // Never log credentials, model errors or private summaries.
      }
      client.end();
    });
  });
}
