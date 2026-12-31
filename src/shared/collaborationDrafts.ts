import type { CollaborationTask } from './collaboration';

export function draftCommand(prompt: string) {
  const match =
    /^(?:请|帮我)?(?:生成|整理)(兼容性测试清单|评审摘要)(?:\s*#([a-f0-9]{8}))?[。！!]?$/i.exec(prompt) ??
    /^(?:generate )?(test checklist|review summary)(?:\s+#([a-f0-9]{8}))?[.!]?$/i.exec(prompt);
  if (!match) return;
  return { tests: /测试|test/i.test(match[1]), prefix: match[2]?.toLowerCase() };
}

export function taskNumber(task: CollaborationTask) {
  return task.id.replace(/^collab_/, '').slice(0, 8);
}

export function draftCandidates(tasks: CollaborationTask[], workflow: string, prefix?: string) {
  return tasks.filter(
    task =>
      task.protocolVersion === 2 && task.source.workflowId === workflow && (!prefix || taskNumber(task) === prefix),
  );
}

// Keep the draft outside the model history. Only include locations backed by a factual conclusion.
export interface LocalDraftContent {
  title: string;
  body: string;
  source: string;
}

export function collaborationDraft(
  task: CollaborationTask,
  tests: boolean,
  english: boolean,
): LocalDraftContent | undefined {
  if (task.protocolVersion !== 2 || !task.interaction || !task.delivery || task.status !== 'completed' || task.error)
    return;
  const { principalId, projectId } = task.collaborator;
  const facts = task.conclusions.filter(c => c.type === 'fact');
  const ids = new Set(facts.flatMap(c => c.evidenceIds));
  const sites = task.evidence.filter(
    e => ids.has(e.id) && e.sourceKind === 'file' && e.locator && e.projectId === projectId && e.versionRef,
  );
  if (!sites.length || !projectId) return;
  const decision = task.followUps?.find(t => t.kind === 'compatibility');
  const choice = decision?.answer?.choice;
  if ((task.interaction === 'confirm_compatibility' || decision) && choice !== 'keep' && choice !== 'migrate') return;
  const label = (zh: string, en: string) => (english ? en : zh);
  const title = tests ? label('兼容性测试清单', 'Test checklist') : label('评审摘要', 'Review summary');
  const policy =
    choice === 'keep'
      ? label('保留兼容', 'Keep compatible')
      : choice === 'migrate'
        ? label('协同迁移', 'Coordinate migration')
        : label('未征求负责人决定', 'No owner decision requested');
  const content = [
    projectId + ' · ' + principalId + ' · ' + policy,
    decision?.symbol && label('确认接口', 'Interface') + ' · ' + decision.symbol,
    '',
    label('仅覆盖授权范围内的同名调用，尚未运行测试。', 'Authorized name matches only. Tests have not been run.'),
  ];
  if (tests) {
    const check =
      choice === 'keep'
        ? label(
            '沿用旧参数调用，核对返回值和异常行为与变更前一致。',
            'Compare return values and errors using the original arguments.',
          )
        : choice === 'migrate'
          ? label(
              '更新调用参数，在约定版本验证返回值和异常行为。',
              'Update arguments and verify results and errors at cutover.',
            )
          : label(
              '对比变更前后的调用参数、返回值和异常行为。',
              'Compare arguments, results and errors before and after the change.',
            );
    if (choice === 'migrate')
      content.push(label('- [ ] 与负责人约定切换版本和回滚方案。', '- [ ] Agree on a cutover and rollback plan.'));
    for (const site of sites) content.push('- [ ] ' + site.locator + ' · ' + check);
    content.push(
      label(
        '- [ ] 验证新接口的正常输入和边界输入，附上测试结果。',
        '- [ ] Test normal and boundary inputs and attach results.',
      ),
    );
  } else {
    for (const fact of facts)
      if (fact.evidenceIds.some(id => sites.some(site => site.id === id))) content.push(fact.statement);
    for (const site of sites) content.push('- ' + site.locator + ' · ' + site.versionRef);
    for (const advice of task.conclusions.filter(c => c.type === 'recommendation'))
      content.push(label('协作方建议', 'Recommendation') + ' · ' + advice.statement);
  }
  const source = [
    label('原问题', 'Question') + ' · ' + task.question,
    decision?.answer?.text && label('负责人原话', 'Owner reply') + ' · ' + decision.answer.text,
    label('来源任务', 'Source task') + ' · ' + task.id,
  ]
    .filter(Boolean)
    .join('\n');
  return { title, body: content.filter(line => line !== undefined).join('\n'), source };
}
