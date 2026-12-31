import { EXECUTION_BACKEND_NAME } from '../shared/executionBackendConfig';
import type { RunStatus } from '../shared/protocol';

export type LocaleId = 'zh-CN' | 'en-US';

export interface Messages {
  back: string;
  forward: string;
  magicBar: string;
  openLocalWorkspace: string;
  toggleSidebar: string;
  noWorkspace: string;
  workspaceReady: string;
  agent: string;
  workbench: string;
  experiments: string;
  comparison: {
    title: string;
    open: string;
    result: string;
    field: string;
    differences: string;
    equal: string;
    uncertain: string;
    metrics: string;
    setup: string;
    outputs: string;
    unchanged: string;
    clear: string;
    delta: string;
    unknown: string;
    context: string;
    input: string;
    models: string;
    env: string;
    different: string;
    artifacts: string;
    noFiles: string;
    unverified: string;
    changed: string;
    same: string;
    absent: string;
    only: string;
    sameLog: string;
    diffLog: string;
  };
  catalog: {
    local: string;
    edit: string;
    name: string;
    notes: string;
    tags: string;
    required: string;
    search: string;
    filters: string;
    tag: string;
    workflow: string;
    source: string;
    evaluation: string;
    unscored: string;
    group: string;
    all: string;
    clear: string;
    noMatch: string;
    conflict: string;
    privateSource: string;
    personal: string;
    empty: string;
    missing: string;
    openRun: string;
    noRun: string;
    teamRun: string;
    scoreModels: string;
    inputHash: string;
    scoreDiff: string;
    offline: string;
    synced: string;
    scoreMissing: string;
    refresh: string;
    tree: string;
    logs: string;
    artifacts: string;
    remote: string;
  };
  versions: string;
  experimentInsight: {
    title: string;
    status: Record<import('../shared/sharedExperiment').ExperimentInsightStatus, string>;
    loading: string;
    upload: string;
    uploadNotice: string;
    session: string;
    submitter: string;
    cancel: string;
    uploading: string;
    confirm: string;
    opening: string;
    open: string;
    retry: string;
    openScore: string;
    absentScore: string;
    deniedScore: string;
    unavailableScore: string;
    traceHint: string;
    shareHint: string;
    linkFailed: string;
    conflict: string;
  };
  sharedExperiment: {
    title: string;
    team: string;
    experiment: string;
    remote: string;
    noRemote: string;
    noExperiments: string;
    unreadable: string;
    preview: string;
    confirm: string;
    sharing: string;
    published: string;
    alreadyShared: string;
    sourceUnpublished: string;
    retryShare: string;
    shareConflict: string;
    shareUnverified: string;
    shareUnreadable: string;
    run: string;
    runCreated: string;
    workflowFile: string;
    version: string;
    snapshot: string;
    snapshotLogs: string;
    optionalLogs: string;
    publishedLogs: string;
    checkout: string;
    loading: string;
    fileUnavailable: string;
    noChanges: string;
  };
  versionPage: {
    views: string;
    history: string;
    changes: string;
    viewDetails: string;
    versionDetails: string;
    more: string;
    currentMarker: string;
    source: string;
    copyCommit: string;
    localExperiments: string;
    versionBranch: string;
    currentVersion: string;
    detachedHead: string;
    noCurrentCommit: string;
    branches: string;
    tags: string;
    commits: string;
    checkoutVersion: string;
    remoteSync: string;
    remoteName: string;
    fetchRemote: string;
    fetchingRemote: string;
    fetchedRemote: string;
    fetchRemoteFailed: string;
    remoteBranches: string;
    remoteTags: string;
    remoteCommitSha: string;
    checkoutRemoteCommit: string;
    pushVersion: string;
    pushVersionTo: (remote: string) => string;
    pushingVersion: string;
    pushedVersion: string;
    pushVersionFailed: string;
    selectedCommit: string;
    checkout: string;
    refreshing: string;
    refresh: string;
    dirty: string;
    busy: string;
    empty: string;
    noRepository: string;
    initGit: string;
    saveVersion: string;
    confirmSave: string;
    modified: string;
    commitScope: string;
    noChanges: string;
    staged: string;
    unstaged: string;
    conflict: string;
    conflictHelp: string;
    filterPath: string;
    prevChanges: string;
    nextChanges: string;
    stageFile: string;
    unstageFile: string;
    discardHunk: string;
    discardHelp: string;
    stageHunk: string;
    unstageHunk: string;
    index: string;
    workingTree: string;
    beforeCommit: string;
    noDiff: string;
    quickCommit: string;
    summary: string;
    switchBranch: string;
    createBranch: string;
    branchSearch: string;
    worktreeHelp: string;
    pull: string;
    push: string;
    pullHelp: string;
    pushHelp: string;
    pulled: string;
    stageWorkspace: string;
    commitMessage: string;
    commitMessageRequired: string;
    commitBranch: string;
    commitBranchRequired: string;
    createTag: string;
    tagName: string;
    tagNameRequired: string;
    tagFailed: string;
  };
  runs: string;
  settings: string;
  workspace: string;
  save: string;
  reviewRun: string;
  confirmRun: string;
  openGit: string;
  runSource: string;
  runLocation: string;
  currentWorkspace: string;
  chooseProgram: string;
  runStartFailed: string;
  errorDialogTitle: string;
  errorDialogClose: string;
  sshDisconnectedMessage: string;
  markdown: string;
  splitVertical: string;
  splitHorizontal: string;
  monitorRuns: string;
  cancel: string;
  readyForRun: string;
  eventsCaptured: (count: number) => string;
  noRuns: string;
  runToSeeEvents: string;
  settingsDescription: string;
  appearance: string;
  lightThemes: string;
  darkThemes: string;
  editorFont: string;
  theme: string;
  language: string;
  general: string;
  savedAutomatically: string;
  done: string;
  selected: string;
  themeDescription: string;
  fonts: string;
  resetFonts: string;
  fontDescription: string;
  interfaceFont: string;
  interfaceSize: string;
  editorSize: string;
  interfaceSample: string;
  languageDescription: string;
  defaultBadge: string;
  selectRun: string;
  selectRunHint: string;
  openTabs: string;
  closeTab: (label: string) => string;
  unsavedChanges: string;
  saveChangesTitle: (file: string) => string;
  saveChangesMessage: string;
  dontSave: string;
  saveFileFailed: string;
  insight: string;
  insightHint: string;
  insightLoadFailed: string;
  openInInsight: string;
  workflowScore: {
    incomplete: string;
    incompleteHelp: string;
    member: string;
    names: string[];
    snapshot: string;
    settings: string;
    defaultProfile: string;
    weights: string;
    resources: string;
    update: string;
    current: string;
    summary: string;
    total: string;
    memberMean: string;
    rule: string;
    review: string;
    none: string;
    completed: string;
    partial: string;
    execution: string;
    card: string;
    unavailable: string;
    error: string;
    notApplicable: string;
  };
  workflowEvaluation: string;
  workflowProgress: Record<'export' | 'transfer' | 'import' | 'score', string>;
  noObservableSessions: string;
  emptyWorkspace: string;
  openFile: string;
  folderNameInput: string;
  deleteFolder: string;
  deleteFolderMessage: string;
  deleteFolderDrafts: string;
  copyPath: string;
  copyRelativePath: string;
  invalidEntryName: string;
  newFile: string;
  newFolder: string;
  renameFile: string;
  deleteFile: string;
  fileNameInput: string;
  deleteFileMessage: string;
  saveBeforeFileAction: string;
  waitForFileOperation: string;
  openFileHint: string;
  graphAdvanced: string;
  cliWrapper: string;
  cpxCapture: string;
  sessionAdvanced: string;
  sessionUnset: string;
  reviewerModelsEmpty: string;
  reviewerThinkingAdaptive: string;
  reviewerThinkingOmitted: string;
  reviewerSelectionUnavailable: string;
  reviewerThinkingBudgetInvalid: string;
  evaluator: string;
  reviewerModel: string;
  reviewerProviderIndex: string;
  reviewerTaskGoal: string;
  reviewerThinking: string;
  reviewerThinkingBudget: string;
  modelPinned: string;
  runProgramPath: string;
  workflowFileRequired: string;
  graphDefault: string;
  graphReviewer: string;
  enabled: string;
  disabled: string;
  runConfig: string;
  runtime: string;
  runLabel: string;
  runLabelPlaceholder: string;
  graphVariables: string;
  addGraphVariable: string;
  paramKeyPlaceholder: string;
  paramValuePlaceholder: string;
  maxParallel: string;
  removeGraphVariable: string;
  agentRuntime: string;
  sessionPrompt: string;
  sessionModel: string;
  sessionSystemPrompt: string;
  sessionMaxIterations: string;
  evidence: {
    title: string;
    details: string;
    isolatedRun: string;
    isolationHelp: string;
    isolationHelpClose: string;
    isolationBlocked: string;
    isolationDirectory: string;
    isolationPaths: string;
    isolationSource: string;
    unsaved: string;
    uncommitted: string;
    isolationLimit: string;
    isolationGraph: string;
    isolationOutput: string;
    awaitingEnd: string;
    endSession: string;
    endSessionTitle: string;
    endSessionMessage: string;
    snapshotRange: string;
    collecting: string;
    incomplete: string;
    files: string;
    commitExperiment: string;
    experimentDefaultMessage: string;
    experimentScope: string;
    experimentMessage: string;
    experimentSaving: string;
    snapshotSaved: string;
    saveExperiment: string;
    manualSaved: string;
    manualDetails: string;
    retrySave: string;
    experimentSaved: string;
    experimentUnavailable: string;
    viewChange: string;
    changeBefore: string;
    changeAfter: string;
    changeContext: string;
    jsonPreview: string;
    changePreview: string;
    changeUnavailable: string;
    moreChangeLines: string;
    noNewline: string;
    noChanges: string;
    moreFiles: string;
    modeChanged: string;
    emptyDiff: string;
    fileChange: { added: string; modified: string; deleted: string };
    omitted: { binary: string; limit: string };
  };
  traceback: {
    title: string;
    configure: string;
    loading: string;
    refresh: string;
    enabled: string;
    disabled: string;
    enable: string;
    disable: string;
    scope: string;
    missing: string;
    empty: string;
    checkpoint: string;
    complete: string;
    dispatch: string;
    unavailable: string;
    unfinished: string;
    unsupported: string;
    opencode: string;
    noTranscript: string;
    preview: string;
    parent: string;
    emptyFolder: string;
    choose: string;
    tooLarge: string;
    emptyFile: string;
    warning: string;
    pending: string;
    confirm: string;
    origin: string;
    directory: string;
  };
  runDetail: {
    hideOverview: string;
    fit: string;
    zoomIn: string;
    zoomOut: string;
    maximize: string;
    restore: string;
    resizeLog: string;
    locate: string;
    pending: string;
    retrying: string;
    graphHelp: string;
    lastSnapshot: string;
    otherLogs: string;
    graph: string;
    attempts: string;
    skipped: string;
    log: string;
    rollback: string;
    rollbackTitle: string;
    rollbackWarning: string;
    confirmRollback: string;
    rollingBack: string;
    rolledBack: string;
    rollbackChanged: string;
    hideLog: string;
    noNodeLogs: string;
    waiting: string;
    overview: string;
    sourceWorkspace: string;
    result: string;
    outcome: { completed: string; failed: string; cancelled: string };
    id: string;
    workflowVersion: string;
    versionCommitted: string;
    inputSnapshot: string;
    versionDraft: string;
    versionUnverified: string;
    versionUnrecorded: string;
    versionSourceDirectory: string;
    versionSource: string;
    versionBaseCommit: string;
    versionExecutionDirectory: string;
    versionDependencies: string;
    versionCopyCommit: string;
    versionCommitCopied: string;
    iteration: string;
    elapsed: string;
    members: string;
    running: string;
    createdAt: string;
    context: string;
    input: string;
    output: string;
    cacheRead: string;
    cacheWrite: string;
    free: string;
    thinking: string;
    you: string;
    replyHint: string;
    newLine: string;
    sessionOverview: string;
    sessionMembers: string;
    experimentRecord: string;
    sessionReply: string;
    sendReply: string;
    handoff: {
      title: string;
      refresh: string;
      previous: string;
      agent: string;
      next: string;
      current: string;
      plugins: string;
      settings: string;
      disabled: string;
      complete: string;
      received: string;
      document: string;
      history: string;
      threshold: string;
      loading: string;
      missing: string;
      scope: string;
      idle: string;
      pending: string;
      finalizing: string;
      enable: string;
      disable: string;
      request: string;
      force: string;
      cancel: string;
      'cancel-agent': string;
    };
    pauseSession: string;
    resumeSession: string;
    stop: string;
    stopSessionTitle: string;
    stopSessionMessage: string;
    stopRunTitle: string;
    stopRunMessage: string;
    status: Record<RunStatus, string>;
    subagents: string;
    mainAgent: string;
    subagentDispatched: string;
    subagentInput: string;
    subagentCall: string;
    subagentEvents: Record<string, string>;
    assistant: string;
    user: string;
    promptPreview: string;
    toolCall: string;
    toolInput: string;
    toolResult: string;
    toolReturned: string;
    notification: string;
  };
  sessionSelectModel: string;
  sessionModelsLoading: string;
  sessionModelsUnavailable: string;
  sessionModelsEmpty: string;
  prompt: string;
  promptPlaceholder: string;
  providers: string;
  providersDescription: string;
  providerKey: string;
  providerKeyRequired: string;
  providerSaveFailed: string;
  providerActivateFailed: string;
  providerModel: string;
  providerBaseUrl: string;
  providerRuntime: string;
  providerActive: string;
  providerValidated: string;
  providerFailed: string;
  providerUntested: string;
  addProvider: string;
  testKey: string;
  saveProviders: string;
  providerTestPassed: string;
  providerTestFailed: string;
  providerSaved: string;
  providerDeleted: string;
  providerName: string;
  providerTesting: string;
  deleteProvider: string;
  providersExisting: string;
  add: string;
}

export const messages: Record<LocaleId, Messages> = {
  'zh-CN': {
    experimentInsight: {
      title: 'Insight 会话',
      status: {
        'not-uploaded': '尚未上传',
        available: '可打开',
        unauthorized: '已上传，当前账号无权访问',
        unconfigured: '已上传，请在 Insight 中配置 Context 仓库',
        'different-lake': '已上传，本机 Insight 使用了不同的 Context 仓库或分支',
        missing: '已上传，当前 Context 仓库中找不到这条录制',
        unavailable: '暂时无法检查 Insight 会话，请确认本机 Insight 和 Context 仓库可用',
      },
      loading: '正在检查 Insight 会话',
      upload: '补传 Insight 会话',
      uploadNotice: '此操作会将所选会话的内容上传到 Insight 配置的 Context 仓库。请确认内容可共享。',
      session: '会话',
      submitter: '提交人',
      cancel: '取消',
      uploading: '正在上传会话',
      confirm: '确认上传会话',
      opening: '正在导入会话',
      open: '在 Insight 中打开',
      retry: '重新检查会话',
      openScore: '查看整次运行评分卡',
      absentScore: '当前 Insight 尚未导入整次运行。请先导入完整运行包。',
      deniedScore: '当前账号无权访问 Insight 中的整次运行。',
      unavailableScore: 'Insight 无法核实这次运行，请检查服务和运行信息后重试。',
      traceHint: '单成员会话仅用于轨迹追踪。完整评分证据需在有权限的 Insight 中查看。',
      shareHint: '可在「版本 → 团队实验」中打开这条记录并补传 Insight 会话。',
      linkFailed: '会话已上传至 Insight，但项目引用未保存。请重试同一会话。',
      conflict: '远端实验的报告、快照或会话引用已变更。请获取远端更新后查看。',
    },
    sharedExperiment: {
      title: '共享实验',
      team: '团队实验',
      experiment: '实验',
      remote: '项目远端',
      noRemote: '请先为项目配置 Git 远端。',
      noExperiments: '此远端没有已获取的团队实验。',
      unreadable: '无法读取实验',
      preview: '预览共享',
      confirm: '确认共享',
      sharing: '正在共享实验…',
      published: '实验已共享',
      alreadyShared: '该实验已共享',
      sourceUnpublished: '请先将来源工作流分支或版本标签推送到此远端。',
      retryShare: '远端尚无此实验。解决 Git 错误后，可再次确认共享同一实验。',
      shareConflict: '共享冲突。同一实验 ID 的远端快照或报告与本地不同，双方记录均已保留。',
      shareUnverified: '暂时无法核对远端实验。再次确认可重新核对同一实验。',
      shareUnreadable: '远端已有同一实验 ID，但无法读取其报告。双方记录均已保留。',
      run: '运行 ID',
      runCreated: '运行创建时间',
      workflowFile: '工作流文件',
      version: '运行时的工作流版本',
      snapshot: '实验快照',
      snapshotLogs: '快照内日志（随快照发布）',
      optionalLogs: '独立日志（勾选后共享）',
      publishedLogs: '已共享的独立日志',
      checkout: '打开实验快照',
      loading: '正在加载…',
      fileUnavailable: '此文件可在实验快照中查看。',
      noChanges: '快照中没有变更文件。',
    },
    providerTesting: '测试中…',
    deleteProvider: '删除',
    openFileHint: '从左侧工作区打开文件',
    evidence: {
      title: '运行产物',
      details: '运行产物详情',
      isolatedRun: '隔离工作区运行',
      isolationHelp: '隔离工作区运行说明',
      isolationHelpClose: '关闭',
      isolationBlocked: '无法启动隔离运行',
      isolationDirectory: '本次运行会在独立 Git 工作树中执行，相对路径从检出的项目目录解析。',
      isolationPaths: '绝对路径会原样使用，可能找不到文件，也可能访问原工作区或其他目录。',
      isolationSource: '隔离运行以 HEAD 为基准，启动时纳入已核对路径的磁盘内容。',
      unsaved: '编辑器中有未保存的改动。请先保存，再核对输入快照。',
      uncommitted: '工作区有未提交的改动。请提交、运行 git stash -u 或选择「当前工作区调试」。',
      isolationLimit: '文件快照上限为 10,000 项和 128 MiB。',
      isolationGraph: 'Graph 的 work_dir 必须留空或设为 .，工作流文件必须在工作区内。',
      isolationOutput: '工作树中的改动可在运行产物中查看，应用不会自动合并回原工作区。',
      awaitingEnd: '可继续回复。结束会话后生成一份最终报告。',
      endSession: '结束会话',
      endSessionTitle: '结束会话并生成报告？',
      endSessionMessage: '结束后无法继续回复。应用会记录独立工作树的最终变更。',
      snapshotRange: '快照时间',
      collecting: '正在采集运行产物…',
      incomplete: '运行产物采集未完成。',
      files: '文件变更',
      commitExperiment: '提交实验记录',
      experimentDefaultMessage: '记录实验运行',
      experimentScope: '将保存运行结束时整棵工作树中已跟踪和未被 Git 忽略的文件到本地实验分支。',
      experimentMessage: '提交说明',
      experimentSaving: '正在提交…',
      snapshotSaved: '实验快照已保存',
      saveExperiment: '保存实验',
      manualSaved: '实验已保存',
      manualDetails: '普通调试未采集隔离文件快照。保存时间',
      retrySave: '重试保存实验',
      experimentSaved: '实验记录已提交',
      experimentUnavailable: '无法保存此运行的 Git 文件树。',
      viewChange: '查看',
      changeBefore: '运行前',
      changeAfter: '运行后',
      changeContext: '显示变更行和附近的上下文。',
      jsonPreview: 'JSON 结构预览',
      changePreview: '文件内容对照',
      changeUnavailable: '无法预览此文件的文本变更。',
      moreChangeLines: '显示更多行',
      noNewline: '文件末尾没有换行符',
      noChanges: '快照范围内没有文件变更。',
      moreFiles: '显示更多文件',
      modeChanged: '文件权限发生变更。',
      emptyDiff: '没有文本行变更。',
      fileChange: {
        added: '新增',
        modified: '修改',
        deleted: '删除',
      },
      omitted: {
        binary: '二进制文件，无文本 diff。',
        limit: '超出 diff 大小限制。',
      },
    },
    traceback: {
      title: '会话回滚',
      configure: '配置会话回滚',
      loading: '正在加载…',
      refresh: '刷新',
      enabled: '已启用',
      disabled: '未启用',
      enable: '启用插件',
      disable: '禁用插件',
      scope: '影响当前 Controller 的所有会话。启用后会保存文件快照，无法补录历史检查点。',
      missing: '当前 Controller 未安装 Agent Traceback 或不支持插件管理。',
      empty: '暂无检查点。启用后，一级子 Agent 启动或会话正常完成时会创建检查点。',
      checkpoint: '检查点',
      complete: '会话完成',
      dispatch: '子 Agent 启动前',
      unavailable: '此检查点没有可用的文件快照',
      unfinished: '请等待会话结束后再回滚。运行中或已暂停的会话只能预览。',
      unsupported: '仅支持 Claude CLI 和 OpenCode 会话回滚。',
      opencode: 'OpenCode 需要兼容的会话库。插件 0.1.0 可恢复 1.4.7 的记录，无法恢复 2.2.5 的新格式。',
      noTranscript: '缺少原生会话 ID，无法恢复对话。',
      preview: '文件快照',
      parent: '上级目录',
      emptyFolder: '没有可预览的文件',
      choose: '选择文件预览内容',
      tooLarge: '文件过大，无法预览',
      emptyFile: '空文件',
      warning: '在临时目录恢复文件和对话，不覆盖原工作区。新会话会继续执行，可能访问外部资源并产生模型费用。',
      pending: '正在处理…',
      confirm: '确认回滚并启动新会话',
      origin: '回滚来源',
      directory: '临时目录',
    },
    runDetail: {
      hideOverview: '收起概览',
      fit: '适应画布',
      zoomIn: '放大',
      zoomOut: '缩小',
      maximize: '最大化',
      restore: '还原',
      resizeLog: '调整日志高度',
      locate: '定位节点',
      pending: '等待',
      retrying: '重试中',
      graphHelp: '拖动平移 · 滚轮缩放 · 点击节点查看日志',
      lastSnapshot: '上次快照',
      otherLogs: '其他日志',
      graph: '运行图',
      attempts: '尝试次数',
      skipped: '已跳过',
      log: '运行日志',
      rollback: '回滚节点',
      rollbackTitle: '回滚到节点开始时的检查点？',
      rollbackWarning: '受影响的任务会停止，工作区文件可能被覆盖，相关下游节点将重新执行。暂停中的运行仍会保持暂停。',
      confirmRollback: '确认回滚',
      rollingBack: '回滚中…',
      rolledBack: '回滚成功',
      rollbackChanged: '检查点已变化，请重新选择节点。',
      hideLog: '收起日志',
      noNodeLogs: '该节点暂无日志',
      waiting: '等待运行事件…',
      overview: '概览',
      sourceWorkspace: '源工作区',
      result: '运行结果',
      outcome: {
        completed: '成功',
        failed: '失败',
        cancelled: '中断',
      },
      id: '运行 ID',
      workflowVersion: '工作流版本',
      versionCommitted: 'Git 提交',
      inputSnapshot: '输入快照',
      versionDraft: '未提交草稿',
      versionUnverified: '版本未验证',
      versionUnrecorded: '未记录',
      versionSourceDirectory: '工作流目录',
      versionSource: '运行源文件',
      versionBaseCommit: '草稿基准提交',
      versionExecutionDirectory: '运行目录',
      versionDependencies: '运行依赖',
      versionCopyCommit: '复制提交 SHA',
      versionCommitCopied: '已复制提交 SHA',
      iteration: '迭代',
      elapsed: '耗时',
      members: '成员会话',
      running: '运行中',
      createdAt: '创建时间',
      context: '上下文用量',
      input: '输入',
      output: '输出',
      cacheRead: '缓存读取',
      cacheWrite: '缓存写入',
      free: '剩余用量',
      thinking: '思考',
      you: '你',
      replyHint: '回复会话，补充要求或调整方向…',
      newLine: 'Shift + Enter 换行',
      sessionOverview: '运行概览',
      sessionMembers: '会话成员',
      experimentRecord: '实验记录',
      sessionReply: '人工回复',
      sendReply: '发送',
      handoff: {
        title: '会话交接',
        refresh: '刷新交接状态',
        previous: '原会话',
        agent: '交接会话',
        next: '后续会话',
        current: '当前',
        plugins: '插件管理',
        settings: '管理 Breather',
        disabled: '未启用',
        complete: '已交接',
        received: '已接手',
        document: '查看交接文档',
        history: '交接记录',
        threshold: '自动交接阈值',
        loading: '正在读取交接状态',
        missing: '请在 Controller 环境安装 Breather 插件。',
        scope: '插件开关影响此 Controller 的所有会话。启用后，超出上下文阈值可自动交接。',
        idle: '已启用，暂无交接',
        pending: '等待交接',
        finalizing: '正在生成交接文档',
        enable: '启用 Breather',
        disable: '禁用 Breather',
        request: '按阈值交接',
        force: '强制交接（忽略阈值）',
        cancel: '取消待处理交接',
        'cancel-agent': '终止交接代理并标记失败',
      },
      pauseSession: '暂停',
      resumeSession: '继续',
      stop: '停止',
      stopSessionTitle: '停止会话？',
      stopSessionMessage: '停止后，无法再向此会话发送回复。已有日志仍可查看。',
      stopRunTitle: '停止工作流？',
      stopRunMessage: '停止后，本次工作流将结束。已有日志仍可查看。',
      status: {
        queued: '排队中',
        running: '运行中',
        paused: '已暂停',
        failed: '失败',
        completed: '已完成',
        cancelled: '已停止',
      },
      subagents: '子代理',
      mainAgent: '主代理',
      subagentDispatched: '已调用',
      subagentInput: '子代理输入',
      subagentCall: '子代理调用',
      assistant: '助手消息',
      user: '用户消息',
      promptPreview: '可能仅显示前 200 个字符 · ',
      toolCall: '工具调用',
      toolInput: '参数',
      toolResult: '结果',
      toolReturned: '已返回',
      notification: '通知',
      subagentEvents: {
        subagent_start: '子代理启动',
        subagent_progress: '子代理进度',
        subagent_stop: '子代理结束',
        subagent_context: '子代理上下文',
      },
    },
    graphAdvanced: '高级参数',
    cliWrapper: 'CLI 包装命令',
    cpxCapture: '通过 cpx 捕获',
    sessionAdvanced: '高级设置',
    sessionUnset: '未设置',
    reviewerModelsEmpty: '没有可用的 Reviewer 模型',
    reviewerThinkingAdaptive: '自适应',
    reviewerThinkingOmitted: '省略',
    reviewerSelectionUnavailable: '所选 Reviewer 模型或思考模式已不可用。请在高级设置中重新选择，或关闭 Reviewer。',
    reviewerThinkingBudgetInvalid: 'Reviewer 思考预算必须是至少 1024 的整数。',
    evaluator: '评估器',
    reviewerModel: 'Reviewer 模型',
    reviewerProviderIndex: 'Reviewer 供应商索引',
    reviewerTaskGoal: 'Reviewer 目标',
    reviewerThinking: 'Reviewer 思考',
    reviewerThinkingBudget: 'Reviewer 思考预算',
    modelPinned: '固定模型',
    back: '后退',
    forward: '前进',
    magicBar: '询问 Agent 或描述任务…',
    openLocalWorkspace: '打开本地工作区',
    toggleSidebar: '切换侧边栏',
    noWorkspace: '未选择工作区',
    workspaceReady: '工作区已就绪',
    agent: 'Agent',
    workbench: '工作台',
    experiments: '实验',
    comparison: {
      title: '对比实验',
      open: '查看实验',
      result: '对比结果',
      field: '对比项',
      differences: '仅看差异',
      equal: '相同',
      uncertain: '待核实',
      metrics: '评分与用量',
      setup: '运行与配置',
      outputs: '产物差异',
      unchanged: '没有已确认的差异',
      clear: '清空选择',
      delta: '总分差（B − A）',
      unknown: '评分标准不同或无法核实，仅展示原始分数。',
      context: '未记录评测集版本和用例，无法判断版本改动效果。',
      input: '输入',
      models: '执行模型',
      env: '执行环境',
      different: '不同',
      artifacts: '查看产物',
      noFiles: '未保存产物清单',
      unverified: '仅有文件清单，无法核实内容',
      changed: '文件差异不同',
      same: '文件差异一致',
      absent: '清单中无此项',
      only: '仅见于',
      sameLog: '日志内容一致',
      diffLog: '日志内容不同',
    },
    catalog: {
      edit: '编辑实验',
      name: '实验名称',
      notes: '备注',
      tags: '标签（逗号分隔）',
      required: '请输入实验名称。',
      search: '搜索实验名称',
      filters: '筛选',
      tag: '实验标签',
      workflow: '工作流',
      source: '来源',
      evaluation: '评测状态',
      unscored: '未记录',
      group: '按工作流分组',
      all: '全部',
      clear: '清空筛选',
      noMatch: '没有符合条件的实验。',
      conflict: '同一实验的版本或快照不一致，已分开列出。',
      privateSource: '本地记录',
      local: '本地执行',
      personal: '本地实验',
      empty: '暂无实验。请先完成隔离运行，或在「版本」中获取远端更新。',
      missing: '此记录未保存该信息',
      openRun: '打开原运行',
      noRun: '当前工作区的运行历史中找不到原运行。',
      teamRun: '团队报告不含原运行，请通过 Insight 查看已上传的会话。',
      scoreModels: '运行模型',
      inputHash: '输入摘要',
      scoreDiff: '各来源保存的评分快照不同，请核对分数、时间和配置。',
      offline: '离线，仅显示已同步的摘要、版本和评分。重新连接后可查看完整产物。',
      synced: '最近成功同步',
      scoreMissing: '评分 · 未记录',
      refresh: '刷新实验',
      tree: '文件树已保存，尚未创建快照提交',
      logs: '独立日志',
      artifacts: '产物',
      remote: '远程实验',
    },
    versions: '版本',
    versionPage: {
      views: '版本视图',
      history: '版本历史',
      changes: '变更',
      viewDetails: '查看详情',
      versionDetails: '版本详情',
      more: '更多操作',
      currentMarker: '当前',
      source: '来源',
      copyCommit: '复制 SHA',
      localExperiments: '本地实验',
      versionBranch: '版本分支',
      currentVersion: '当前版本',
      detachedHead: '游离 HEAD',
      noCurrentCommit: '当前分支还没有提交。可在下方创建首次提交。',
      branches: '本地分支',
      tags: '版本',
      commits: '最近提交',
      checkoutVersion: '检出版本',
      remoteSync: '远端同步',
      remoteName: 'Git 远端',
      fetchRemote: '获取远端更新',
      fetchingRemote: '正在获取远端更新…',
      fetchedRemote: '已获取远端更新。',
      fetchRemoteFailed: '获取失败。',
      remoteBranches: '远端分支',
      remoteTags: '远端版本',
      remoteCommitSha: '所选远端的完整提交 SHA',
      checkoutRemoteCommit: '按 SHA 检出',
      pushVersion: '推送所选版本',
      pushVersionTo: remote => `推送到 ${remote}`,
      pushingVersion: '正在推送所选版本…',
      pushedVersion: '已推送所选版本。',
      pushVersionFailed: '推送失败。',
      selectedCommit: '所选提交 SHA',
      checkout: '检出到编辑区',
      refreshing: '正在读取 Git 版本…',
      refresh: '刷新版本',
      dirty: '请先保存或关闭有未保存改动的编辑器。',
      busy: '工作区正在执行操作，请稍后重试。',
      empty: '打开工作区后查看版本。',
      noRepository: '当前工作区还没有 Git 仓库。初始化后即可创建首次提交。',
      initGit: '初始化 Git',
      saveVersion: '保存版本',
      confirmSave: '确认保存版本',
      modified: '已修改',
      commitScope: '暂存按钮只处理当前工作区。提交会纳入列表中标记为已暂存的仓库文件。',
      noChanges: '没有已保存的变更。',
      staged: '已暂存',
      unstaged: '未暂存',
      conflict: '冲突',
      conflictHelp: '文件存在合并冲突，请先在编辑器中解决冲突，在终端确认解决后刷新。',
      filterPath: '按路径筛选',
      prevChanges: '上一页',
      nextChanges: '下一页',
      stageFile: '暂存文件',
      unstageFile: '取消暂存文件',
      discardHunk: '放弃此块',
      discardHelp: '将此处恢复到暂存区内容，丢失的修改无法通过 Git 找回。其他改动和暂存区保持不变。',
      stageHunk: '暂存此块',
      unstageHunk: '取消暂存此块',
      index: '暂存区',
      workingTree: '工作区',
      beforeCommit: '提交前',
      noDiff: '无法显示文本差异。二进制、大文件或仅属性变更可按文件操作。',
      quickCommit: '提交',
      summary: '提交说明（⌘/Ctrl + Enter）',
      switchBranch: '切换分支',
      createBranch: '从 HEAD 新建并打开',
      branchSearch: '搜索或输入新分支名称',
      worktreeHelp: '分支在独立工作树中打开。当前工作树的暂存和未提交内容会留在原处。',
      pull: '拉取',
      push: '推送',
      pullHelp: '获取同名远端分支，只有工作区干净且可以快进时才更新文件。分叉时停止。',
      pushHelp: '将已提交的内容推送到同名远端分支。不会强制推送。',
      pulled: '已完成拉取。',
      stageWorkspace: '暂存当前工作区',
      commitMessage: '提交说明',
      commitMessageRequired: '请填写提交说明。',
      commitBranch: '新分支名称',
      commitBranchRequired: '请填写新分支名称。',
      createTag: '同时打标签',
      tagName: '版本名称',
      tagNameRequired: '请填写版本名称。',
      tagFailed: '提交成功，但创建版本失败。',
    },
    runs: '运行',
    settings: '设置',
    workspace: '工作区',
    save: '保存',
    reviewRun: '核对运行配置',
    confirmRun: '确认启动',
    openGit: '前往版本',
    runSource: '重跑来源',
    runLocation: '执行位置',
    currentWorkspace: '当前工作区',
    chooseProgram: '未选择运行文件',
    runStartFailed: '无法启动运行',
    errorDialogTitle: '操作失败',
    errorDialogClose: '关闭',
    sshDisconnectedMessage: '草稿保留在当前窗口。可立即重新连接，或稍后从顶部提示条重试。',
    markdown: 'Markdown',
    splitVertical: '左右拆分编辑器',
    splitHorizontal: '上下拆分编辑器',
    monitorRuns: '查看工作流运行状态和执行证据。',
    cancel: '取消',
    readyForRun: '准备开始新的运行',
    eventsCaptured: count => `${count} 条日志`,
    noRuns: '暂无运行记录',
    runToSeeEvents: '运行工作流后，执行事件会显示在这里。',
    settingsDescription: '调整工作台的主题和字体。',
    appearance: '外观',
    lightThemes: '浅色主题',
    darkThemes: '深色主题',
    editorFont: '编辑器字体',
    theme: '主题',
    language: '语言',
    general: '常规',
    savedAutomatically: '更改会自动保存',
    done: '完成',
    selected: '已选择',
    themeDescription: '选择工作台使用的颜色主题，界面、编辑器和面板会同步切换。',
    fonts: '字体',
    resetFonts: '恢复默认字体',
    fontDescription: '界面字号对应正文大小，标题和辅助文字按比例缩放。未安装的字体将使用系统替代字体。',
    interfaceFont: '界面字体',
    interfaceSize: '界面字号',
    editorSize: '编辑器字号',
    interfaceSample: '工作台 · 版本历史 Aa 123',
    languageDescription: '设置工作台界面语言，更改后会立即生效。',
    defaultBadge: '默认',
    selectRun: '未选择运行',
    selectRunHint: '在左侧运行列表选择一条记录，查看执行详情。',
    openTabs: '已打开的标签页',
    closeTab: label => '关闭 ' + label,
    unsavedChanges: '有未保存的修改',
    saveChangesTitle: file => `是否保存对 ${file} 的修改？`,
    saveChangesMessage: '如果不保存，本次修改将丢失。',
    dontSave: '不保存',
    saveFileFailed: '保存失败，修改仍保留在编辑器中。',
    insight: '观测',
    insightHint: '正在加载 Context Insight。',
    insightLoadFailed: '无法加载观测视图。请确认 context-insight 可运行，然后重新打开观测页。',
    openInInsight: '在 Insight 中查看',
    workflowScore: {
      names: ['完成度', '行为可信', '质量', '效率', '冗余度', '自主性'],
      incomplete: '评测证据不完整',
      incompleteHelp: '评测证据不完整。请检查运行包和成员转录，补齐后再次点击「工作流评测」。已有会话证据仍可查看。',
      member: '会话证据',
      snapshot: '评分快照',
      settings: '评分配置',
      defaultProfile: '默认配置',
      weights: '实际权重',
      resources: '整次运行（Insight 成员合计，Controller 创建至结束）',
      update: '更新评分快照',
      current: '查看当前评分卡',
      summary: '评分摘要',
      total: '总分',
      memberMean: '成员均分',
      rule: '规则评分',
      review: '模型评审',
      none: '未发起',
      completed: '已完成',
      partial: '部分完成',
      execution: '执行',
      card: '完整评分卡',
      unavailable: '未记录',
      error: '评分失败',
      notApplicable: '不适用',
    },
    workflowEvaluation: '工作流评测',
    workflowProgress: {
      score: '正在读取评分',
      export: 'Controller 导出中',
      transfer: '正在准备运行包',
      import: 'Insight 导入中',
    },
    noObservableSessions: '该运行没有可观测的会话',
    emptyWorkspace: '工作区为空',
    openFile: '打开文件',
    folderNameInput: '文件夹名称',
    deleteFolder: '删除文件夹',
    deleteFolderMessage: '此操作将永久删除该文件夹及其中的所有内容。',
    deleteFolderDrafts: '文件夹内的未保存改动也会丢弃。',
    copyPath: '复制路径',
    copyRelativePath: '复制相对路径',
    invalidEntryName: '请输入名称，不能包含路径分隔符。',
    newFile: '新建文件',
    newFolder: '新建文件夹',
    renameFile: '重命名',
    deleteFile: '删除',
    fileNameInput: '文件名',
    deleteFileMessage: '此操作将永久删除该文件。',
    saveBeforeFileAction: '请先保存或放弃该文件的未保存改动。',
    waitForFileOperation: '请等待正在进行的文件操作结束后再试。',
    runProgramPath: '运行文件',
    workflowFileRequired: '请打开一个工作流文件，或在「运行文件」中填写路径。',
    graphDefault: '使用 Graph 配置',
    graphReviewer: 'Reviewer',
    enabled: '启用',
    disabled: '禁用',
    runConfig: '运行配置',
    runtime: '运行时',
    runLabel: '运行名称',
    runLabelPlaceholder: '默认使用文件名',
    graphVariables: '工作流变量',
    addGraphVariable: '添加变量',
    paramKeyPlaceholder: '键',
    paramValuePlaceholder: '值',
    maxParallel: '最大并行数',
    removeGraphVariable: '移除变量',
    agentRuntime: 'Agent 运行时',
    sessionPrompt: '提示词',
    sessionModel: '模型',
    sessionSelectModel: '请选择模型',
    sessionModelsLoading: '正在加载模型…',
    sessionModelsUnavailable: '无法加载模型列表',
    sessionModelsEmpty: '该运行时没有可用模型',
    sessionSystemPrompt: '系统提示词',
    sessionMaxIterations: '最大迭代',
    prompt: '提示词',
    promptPlaceholder: '可选的工作流初始提示词',
    providers: '模型供应商',
    providersDescription: `配置 ${EXECUTION_BACKEND_NAME} 的模型供应商密钥与端点，供会话运行使用。`,
    providerKey: 'API 密钥',
    providerKeyRequired: '请填写 API 密钥。',
    providerSaveFailed: '无法保存模型供应商。',
    providerActivateFailed: '无法启用模型供应商。',
    providerModel: '模型',
    providerBaseUrl: '地址',
    providerRuntime: '运行时',
    providerActive: '使用',
    providerValidated: '校验通过',
    providerFailed: '校验失败',
    providerUntested: '未校验',
    addProvider: '添加供应商',
    testKey: '测试',
    saveProviders: '保存供应商',
    providerTestPassed: '测试通过',
    providerTestFailed: '测试失败',
    providerSaved: '供应商已保存',
    providerDeleted: '供应商已删除',
    providerName: '显示名称',
    providersExisting: '已有供应商',
    add: '添加',
  },
  'en-US': {
    experimentInsight: {
      title: 'Insight session',
      status: {
        'not-uploaded': 'Not uploaded',
        available: 'Available to open',
        unauthorized: 'Uploaded, but this account has no access',
        unconfigured: 'Uploaded. Configure your Context repository in Insight.',
        'different-lake': 'Uploaded. Insight is configured for a different Context repository or branch.',
        missing: 'Uploaded. This recording could not be found in the Context repository.',
        unavailable: 'Unable to check the session. Check the Insight service and Context repository.',
      },
      loading: 'Checking the Insight session',
      upload: 'Upload Insight session',
      uploadNotice: 'The selected session will be uploaded to the Context repository configured in Insight.',
      session: 'Session',
      submitter: 'Submitter',
      cancel: 'Cancel',
      uploading: 'Uploading session',
      confirm: 'Confirm session upload',
      opening: 'Importing session',
      open: 'Open in Insight',
      retry: 'Check session again',
      openScore: 'Open workflow scorecard',
      absentScore: 'Import the full run bundle into this Insight instance first.',
      deniedScore: 'You do not have permission to view this run in Insight.',
      unavailableScore: 'Insight could not verify this run. Check the service and run details, then retry.',
      traceHint: 'Individual sessions show traces only. Full scoring evidence requires access in Insight.',
      shareHint: 'To upload its Insight session, open this record under Versions → Team experiments.',
      linkFailed:
        'The session reached Insight, but the project reference could not be saved. Retry the same session.',
      conflict:
        'The remote experiment report, snapshot or session reference changed. Fetch remote updates to review it.',
    },
    sharedExperiment: {
      title: 'Shared experiment',
      team: 'Team experiments',
      experiment: 'Experiment',
      remote: 'Project remote',
      noRemote: 'Configure a Git remote for this project first.',
      noExperiments: 'No team experiments have been fetched from this remote.',
      unreadable: 'Unable to read experiment',
      preview: 'Preview sharing',
      confirm: 'Confirm sharing',
      sharing: 'Sharing experiment…',
      published: 'Experiment shared',
      alreadyShared: 'Experiment already shared',
      sourceUnpublished: 'Push the source workflow branch or version tag to this remote first.',
      retryShare: 'The remote has no record of this experiment. Resolve the Git error and confirm sharing again.',
      shareConflict:
        'Sharing conflict. The remote has a different snapshot or report for this ID. Both records remain intact.',
      shareUnverified: 'The remote experiment could not be verified. Confirm again to check the same experiment.',
      shareUnreadable:
        'The report on the remote could not be read for this experiment ID. Both records remain intact.',
      run: 'Run ID',
      runCreated: 'Run created',
      workflowFile: 'Workflow file',
      version: 'Workflow version at run time',
      snapshot: 'Experiment snapshot',
      snapshotLogs: 'Logs included in the snapshot',
      optionalLogs: 'Standalone logs (select to share)',
      publishedLogs: 'Shared standalone logs',
      checkout: 'Open experiment snapshot',
      loading: 'Loading…',
      fileUnavailable: 'Open the experiment snapshot to view this file.',
      noChanges: 'The snapshot contains no changed files.',
    },
    providerTesting: 'Testing…',
    deleteProvider: 'Delete',
    openFileHint: 'Open a file from the workspace sidebar',
    evidence: {
      title: 'Run Artifacts',
      details: 'Run artifact details',
      isolatedRun: 'Run in an isolated workspace',
      isolationHelp: 'About isolated workspace runs',
      isolationHelpClose: 'Close',
      isolationBlocked: 'Cannot start isolated run',
      isolationDirectory:
        'This run starts in a separate Git worktree. Relative paths resolve from the checked-out project directory.',
      isolationPaths:
        'Absolute paths remain literal. They can fail or reach the original workspace or another directory.',
      isolationSource: 'Isolated runs use HEAD plus the saved contents of reviewed paths.',
      unsaved: 'Some edits are unsaved. Save them before reviewing the input snapshot.',
      uncommitted: 'The workspace has uncommitted changes. Commit or stash them, or debug in the current workspace.',
      isolationLimit: 'File snapshots are limited to 10,000 entries and 128 MiB.',
      isolationGraph:
        'Leave the Graph work_dir empty or set it to a dot. Keep the workflow file inside the workspace.',
      isolationOutput:
        'Changes in the worktree appear under Run Artifacts. The original workspace receives no automatic merge.',
      awaitingEnd: 'You can continue replying. End the session to generate one final report.',
      endSession: 'End session',
      endSessionTitle: 'End session and generate the report?',
      endSessionMessage:
        'Ending the session closes it to replies and captures the final changes in its exclusive workspace.',
      snapshotRange: 'Snapshot interval',
      collecting: 'Collecting run artifacts…',
      incomplete: 'Run artifact collection is incomplete.',
      files: 'File changes',
      commitExperiment: 'Commit experiment',
      experimentDefaultMessage: 'Record experiment run',
      experimentScope:
        'Saves all tracked and non-ignored files from the finished worktree on a local experiment branch.',
      experimentMessage: 'Commit message',
      experimentSaving: 'Committing…',
      snapshotSaved: 'Experiment snapshot saved',
      saveExperiment: 'Save experiment',
      manualSaved: 'Experiment saved',
      manualDetails: 'Debug runs have no isolated snapshot. Saved at',
      retrySave: 'Retry saving experiment',
      experimentSaved: 'Experiment committed',
      experimentUnavailable: 'Could not preserve this run’s Git tree.',
      viewChange: 'View',
      changeBefore: 'Before run',
      changeAfter: 'After run',
      changeContext: 'Shows changed lines and surrounding context.',
      jsonPreview: 'JSON preview',
      changePreview: 'File comparison',
      changeUnavailable: 'This file’s text changes cannot be previewed.',
      moreChangeLines: 'Show more lines',
      noNewline: 'No newline at end of file',
      noChanges: 'No file changes in the snapshot scope.',
      moreFiles: 'Show more files',
      modeChanged: 'File permissions changed.',
      emptyDiff: 'No text lines changed.',
      fileChange: {
        added: 'Added',
        modified: 'Modified',
        deleted: 'Deleted',
      },
      omitted: {
        binary: 'Binary file. Text diff unavailable.',
        limit: 'Diff size limit exceeded.',
      },
    },
    traceback: {
      title: 'Session rollback',
      configure: 'Configure rollback',
      loading: 'Loading…',
      refresh: 'Refresh',
      enabled: 'Enabled',
      disabled: 'Disabled',
      enable: 'Enable plugin',
      disable: 'Disable plugin',
      scope: 'Affects all sessions on this Controller. Only future checkpoints are saved to disk.',
      missing: 'This Controller lacks Agent Traceback or plugin management.',
      empty: 'No checkpoints yet. They are saved at first-level subagent launch and normal session completion.',
      checkpoint: 'Checkpoint',
      complete: 'Session complete',
      dispatch: 'Before dispatch',
      unavailable: 'Snapshot unavailable',
      unfinished: 'Wait for the session to finish. Running and paused sessions are preview only.',
      unsupported: 'Only Claude CLI and OpenCode sessions support rollback.',
      opencode: 'Plugin 0.1.0 can restore OpenCode 1.4.7 sessions. The new 2.2.5 format is unsupported.',
      noTranscript: 'A native session ID is required to restore the conversation.',
      preview: 'File snapshot',
      parent: 'Parent folder',
      emptyFolder: 'No files to preview',
      choose: 'Select a file to preview',
      tooLarge: 'File too large to preview',
      emptyFile: 'Empty file',
      warning:
        'Restores files and chat in a temporary folder. The new session can use external resources and incur costs.',
      pending: 'Working…',
      confirm: 'Roll back and start a new session',
      origin: 'Original session',
      directory: 'Temporary folder',
    },
    runDetail: {
      hideOverview: 'Hide overview',
      fit: 'Fit graph',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      maximize: 'Maximize',
      restore: 'Restore',
      resizeLog: 'Resize log',
      locate: 'Locate node',
      pending: 'Waiting',
      retrying: 'Retrying',
      graphHelp: 'Drag to pan · Scroll to zoom · Select a node for logs',
      lastSnapshot: 'Last snapshot',
      otherLogs: 'Other logs',
      graph: 'Run graph',
      attempts: 'Attempts',
      skipped: 'Skipped',
      log: 'Run log',
      rollback: 'Roll back',
      rollbackTitle: 'Restore node start checkpoints?',
      rollbackWarning: 'Affected tasks stop and may rerun. Files may be overwritten. Paused runs stay paused.',
      confirmRollback: 'Confirm rollback',
      rollingBack: 'Rolling back…',
      rolledBack: 'Rollback succeeded',
      rollbackChanged: 'Checkpoints changed. Select the nodes again.',
      hideLog: 'Hide log',
      noNodeLogs: 'No logs for this node yet',
      waiting: 'Waiting for run events…',
      overview: 'Overview',
      sourceWorkspace: 'Source workspace',
      result: 'Run outcome',
      outcome: {
        completed: 'Succeeded',
        failed: 'Failed',
        cancelled: 'Interrupted',
      },
      id: 'Run ID',
      workflowVersion: 'Workflow version',
      versionCommitted: 'Git commit',
      inputSnapshot: 'Input snapshot',
      versionDraft: 'Uncommitted draft',
      versionUnverified: 'Unverified version',
      versionUnrecorded: 'Not recorded',
      versionSourceDirectory: 'Workflow directory',
      versionSource: 'Run source file',
      versionBaseCommit: 'Draft base commit',
      versionExecutionDirectory: 'Run directory',
      versionDependencies: 'Run dependencies',
      versionCopyCommit: 'Copy commit SHA',
      versionCommitCopied: 'Commit SHA copied',
      iteration: 'Iteration',
      elapsed: 'Elapsed',
      members: 'Member sessions',
      running: 'Running',
      createdAt: 'Created',
      context: 'Context usage',
      input: 'Input',
      output: 'Output',
      cacheRead: 'Cache read',
      cacheWrite: 'Cache write',
      free: 'Remaining tokens',
      thinking: 'Thinking',
      you: 'You',
      replyHint: 'Reply with instructions or a change of direction…',
      newLine: 'Shift + Enter for newline',
      sessionOverview: 'Run overview',
      sessionMembers: 'Session members',
      experimentRecord: 'Experiment record',
      sessionReply: 'Manual reply',
      sendReply: 'Send',
      handoff: {
        title: 'Session handoff',
        refresh: 'Refresh handoff status',
        previous: 'Original session',
        agent: 'Handoff session',
        next: 'Follow-up session',
        current: 'Current',
        plugins: 'Plugins',
        settings: 'Manage Breather',
        disabled: 'Disabled',
        complete: 'Handed off',
        received: 'Resumed',
        document: 'View handoff document',
        history: 'Session history',
        threshold: 'Auto handoff threshold',
        loading: 'Loading handoff status',
        missing: 'Install Breather on the Controller.',
        scope: 'Applies to all Controller sessions. Handoff can start automatically above the threshold.',
        idle: 'Enabled, no pending handoff',
        pending: 'Handoff pending',
        finalizing: 'Preparing handoff document',
        enable: 'Enable Breather',
        disable: 'Disable Breather',
        request: 'Check threshold and hand off',
        force: 'Force handoff (ignore threshold)',
        cancel: 'Cancel pending handoff',
        'cancel-agent': 'Stop handoff agent and mark failed',
      },
      pauseSession: 'Pause',
      resumeSession: 'Resume',
      stop: 'Stop',
      stopSessionTitle: 'Stop session?',
      stopSessionMessage:
        'After stopping, you can no longer reply to this session. Its existing logs remain available.',
      stopRunTitle: 'Stop workflow?',
      stopRunMessage: 'Stopping ends this workflow run. Its existing logs remain available.',
      status: {
        queued: 'Queued',
        running: 'Running',
        paused: 'Paused',
        failed: 'Failed',
        completed: 'Completed',
        cancelled: 'Stopped',
      },
      subagents: 'Subagents',
      mainAgent: 'Main agent',
      subagentDispatched: 'Dispatched',
      subagentInput: 'Subagent input',
      subagentCall: 'Subagent call',
      assistant: 'Assistant message',
      user: 'User message',
      promptPreview: 'May show only the first 200 characters · ',
      toolCall: 'Tool call',
      toolInput: 'Input',
      toolResult: 'Result',
      toolReturned: 'Returned',
      notification: 'Notification',
      subagentEvents: {
        subagent_start: 'Subagent started',
        subagent_progress: 'Subagent progress',
        subagent_stop: 'Subagent stopped',
        subagent_context: 'Subagent context',
      },
    },
    graphAdvanced: 'Advanced parameters',
    cliWrapper: 'CLI wrapper',
    cpxCapture: 'Capture through cpx',
    sessionAdvanced: 'Advanced settings',
    sessionUnset: 'Not set',
    reviewerModelsEmpty: 'No reviewer models available',
    reviewerThinkingAdaptive: 'Adaptive',
    reviewerThinkingOmitted: 'Omitted',
    reviewerSelectionUnavailable: 'Reviewer model or mode unavailable. Choose again in Advanced or disable Reviewer.',
    reviewerThinkingBudgetInvalid: 'Reviewer thinking budget must be an integer of at least 1024.',
    evaluator: 'Evaluator',
    reviewerModel: 'Reviewer model',
    reviewerProviderIndex: 'Reviewer provider index',
    reviewerTaskGoal: 'Reviewer task goal',
    reviewerThinking: 'Reviewer thinking',
    reviewerThinkingBudget: 'Reviewer thinking budget',
    modelPinned: 'Pin model',
    back: 'Back',
    forward: 'Forward',
    magicBar: 'Ask Agent or describe a task…',
    openLocalWorkspace: 'Open local workspace',
    toggleSidebar: 'Toggle sidebar',
    noWorkspace: 'No workspace selected',
    workspaceReady: 'Workspace ready',
    agent: 'Agent',
    workbench: 'Workbench',
    experiments: 'Experiments',
    comparison: {
      title: 'Compare experiments',
      open: 'View experiment',
      result: 'Result',
      field: 'Field',
      differences: 'Differences only',
      equal: 'Same',
      uncertain: 'Unverified',
      metrics: 'Scores and usage',
      setup: 'Run and settings',
      outputs: 'Artifacts',
      unchanged: 'No confirmed differences',
      clear: 'Clear selection',
      delta: 'Total difference (B − A)',
      unknown: 'Different or unverified scoring settings. Only saved scores are shown.',
      context: 'Evaluation set version and case are unknown. Version impact cannot be inferred.',
      input: 'Inputs',
      models: 'Execution models',
      env: 'Environment',
      different: 'Different',
      artifacts: 'View artifacts',
      noFiles: 'Artifact list not saved',
      unverified: 'Only file metadata available. Contents unverified.',
      changed: 'Patches differ',
      same: 'Matching patches',
      absent: 'Absent from list',
      only: 'Only in',
      sameLog: 'Matching log contents',
      diffLog: 'Log contents differ',
    },
    catalog: {
      edit: 'Edit experiment',
      name: 'Experiment name',
      notes: 'Notes',
      tags: 'Tags (comma separated)',
      required: 'Enter an experiment name.',
      search: 'Search experiments by name',
      filters: 'Filters',
      tag: 'Experiment tag',
      workflow: 'Workflow',
      source: 'Source',
      evaluation: 'Evaluation status',
      unscored: 'Not recorded',
      group: 'Group by workflow',
      all: 'All',
      clear: 'Clear filters',
      noMatch: 'No matching experiments.',
      conflict: 'Different versions or snapshots for this experiment are listed separately.',
      privateSource: 'Local record',
      local: 'Local execution',
      personal: 'Local experiment',
      empty: 'No experiments. Complete an isolated run or fetch updates in Versions.',
      missing: 'Not saved in this record',
      openRun: 'Open original run',
      noRun: 'Original run not found in this workspace history.',
      teamRun: 'Team reports omit the original run. Open uploaded sessions in Insight.',
      scoreModels: 'Run models',
      inputHash: 'Input digest',
      scoreDiff: 'Saved scores differ across sources. Check scores, dates and settings.',
      offline: 'Offline. Only synced summaries, versions and scores are available. Reconnect to view artifacts.',
      synced: 'Last successful sync',
      scoreMissing: 'Score · Not recorded',
      refresh: 'Refresh experiments',
      tree: 'File tree saved without a snapshot commit',
      logs: 'Standalone logs',
      artifacts: 'Artifacts',
      remote: 'Remote experiment',
    },
    versions: 'Versions',
    versionPage: {
      views: 'Version views',
      history: 'History',
      changes: 'Changes',
      viewDetails: 'View details',
      versionDetails: 'Version details',
      more: 'More actions',
      currentMarker: 'Current',
      source: 'Source',
      copyCommit: 'Copy SHA',
      localExperiments: 'Local experiments',
      versionBranch: 'Version branch',
      currentVersion: 'Current version',
      detachedHead: 'Detached HEAD',
      noCurrentCommit: 'This branch has no commits yet. You can create the first commit below.',
      branches: 'Local branches',
      tags: 'Versions',
      commits: 'Recent commits',
      checkoutVersion: 'Check out a version',
      remoteSync: 'Remote sync',
      remoteName: 'Git remote',
      fetchRemote: 'Fetch remote updates',
      fetchingRemote: 'Fetching remote updates…',
      fetchedRemote: 'Fetched remote updates.',
      fetchRemoteFailed: 'Fetch failed.',
      remoteBranches: 'Remote branches',
      remoteTags: 'Remote versions',
      remoteCommitSha: 'Full commit SHA from the selected remote',
      checkoutRemoteCommit: 'Check out by SHA',
      pushVersion: 'Push selected version',
      pushVersionTo: remote => `Push to ${remote}`,
      pushingVersion: 'Pushing selected version…',
      pushedVersion: 'Pushed selected version.',
      pushVersionFailed: 'Push failed.',
      selectedCommit: 'Selected commit SHA',
      checkout: 'Check out to editor',
      refreshing: 'Loading Git versions…',
      refresh: 'Refresh versions',
      dirty: 'Save or close editors with unsaved changes first.',
      busy: 'The workspace is busy. Try again when the current operation finishes.',
      empty: 'Open a workspace to view versions.',
      noRepository: 'This workspace has no Git repository. Initialize Git to create your first commit.',
      initGit: 'Initialize Git',
      saveVersion: 'Save version',
      confirmSave: 'Confirm save',
      modified: 'Modified',
      commitScope: 'Stage applies to this workspace. Commit includes every staged file shown in the repository list.',
      noChanges: 'There are no workspace changes.',
      staged: 'Staged',
      unstaged: 'Unstaged',
      conflict: 'Conflict',
      conflictHelp: 'Resolve conflicts in the editor, mark them resolved in a terminal and refresh.',
      filterPath: 'Filter by path',
      prevChanges: 'Previous page',
      nextChanges: 'Next page',
      stageFile: 'Stage file',
      unstageFile: 'Unstage file',
      discardHunk: 'Discard hunk',
      discardHelp: 'Restore this hunk from the index. Git cannot undo this. Other edits and the index are preserved.',
      stageHunk: 'Stage hunk',
      unstageHunk: 'Unstage hunk',
      index: 'Index',
      workingTree: 'Working tree',
      beforeCommit: 'Before commit',
      noDiff: 'Text diff unavailable. Use file actions for binary, large or mode-only changes.',
      quickCommit: 'Commit',
      summary: 'Commit message (⌘/Ctrl + Enter)',
      switchBranch: 'Switch branch',
      createBranch: 'Create from HEAD and open',
      branchSearch: 'Find a branch or enter a new name',
      worktreeHelp: 'Branches open in separate worktrees. Staged and unstaged changes stay in the current worktree.',
      pull: 'Pull',
      push: 'Push',
      pullHelp: 'Fetch the matching remote branch and fast-forward a clean worktree. Stop on divergence.',
      pushHelp: 'Push committed changes to the matching remote branch without force.',
      pulled: 'Pull completed.',
      stageWorkspace: 'Stage current workspace',
      commitMessage: 'Commit message',
      commitMessageRequired: 'Enter a commit message.',
      commitBranch: 'New branch name',
      commitBranchRequired: 'Enter a name for the new branch.',
      createTag: 'Create a version',
      tagName: 'Version name',
      tagNameRequired: 'Enter a version name.',
      tagFailed: 'The commit succeeded, but the version could not be created.',
    },
    runs: 'Runs',
    settings: 'Settings',
    workspace: 'Workspace',
    save: 'Save',
    reviewRun: 'Review configuration',
    confirmRun: 'Confirm start',
    openGit: 'Open Versions',
    runSource: 'Based on',
    runLocation: 'Run location',
    currentWorkspace: 'Current workspace',
    chooseProgram: 'No program selected',
    runStartFailed: 'Could not start run',
    errorDialogTitle: 'Operation failed',
    errorDialogClose: 'Close',
    sshDisconnectedMessage: 'Drafts stay in this window. Reconnect now or use the banner later to save and run.',
    markdown: 'Markdown',
    splitVertical: 'Split editor left or right',
    splitHorizontal: 'Split editor up or down',
    monitorRuns: 'Monitor workflow activity and inspect evidence.',
    cancel: 'Cancel',
    readyForRun: 'Ready for a new run',
    eventsCaptured: count => `${count} log entries`,
    noRuns: 'No runs yet',
    runToSeeEvents: 'Run your workflow to see live execution events here.',
    settingsDescription: 'Personalize the workbench theme and font.',
    appearance: 'Appearance',
    lightThemes: 'Light themes',
    darkThemes: 'Dark themes',
    editorFont: 'Editor font',
    theme: 'Theme',
    language: 'Language',
    general: 'General',
    savedAutomatically: 'Changes are saved automatically',
    done: 'Done',
    selected: 'Selected',
    themeDescription: 'Choose the color theme used by the workbench, editors and panels.',
    fonts: 'Fonts',
    resetFonts: 'Reset fonts',
    fontDescription: 'Interface size sets body text. Missing fonts use a system fallback.',
    interfaceFont: 'Interface font',
    interfaceSize: 'Interface size',
    editorSize: 'Editor size',
    interfaceSample: 'Workbench · History Aa 123',
    languageDescription: 'Set the display language of the workbench. Changes apply immediately.',
    defaultBadge: 'Default',
    selectRun: 'No run selected',
    selectRunHint: 'Select a run in the list on the left to view its details.',
    openTabs: 'Open tabs',
    closeTab: label => 'Close ' + label,
    unsavedChanges: 'Unsaved changes',
    saveChangesTitle: file => `Save changes to ${file}?`,
    saveChangesMessage: 'Your changes will be lost if you close without saving.',
    dontSave: 'Don’t Save',
    saveFileFailed: 'Could not save the file. Your changes are still in the editor.',
    insight: 'Insight',
    insightHint: 'Loading Context Insight.',
    insightLoadFailed: 'Could not load Insight. Check that context-insight can run, then reopen the Insight view.',
    openInInsight: 'Open in Insight',
    workflowScore: {
      names: ['Completion', 'Trust', 'Quality', 'Efficiency', 'Redundancy', 'Autonomy'],
      incomplete: 'Incomplete evaluation evidence',
      incompleteHelp: 'Incomplete evaluation evidence. Check the export and restore missing transcripts, then retry.',
      member: 'Session evidence',
      snapshot: 'Score snapshot',
      settings: 'Scoring settings',
      defaultProfile: 'Default profile',
      weights: 'Weights used',
      resources: 'Whole run (Insight member total, Controller creation to finish)',
      update: 'Update score snapshot',
      current: 'Open current scorecard',
      summary: 'Score summary',
      total: 'Total',
      memberMean: 'Member mean',
      rule: 'Rule score',
      review: 'Model review',
      none: 'Not requested',
      completed: 'Complete',
      partial: 'Partial',
      execution: 'Execution',
      card: 'Full scorecard',
      unavailable: 'Not recorded',
      error: 'Scoring failed',
      notApplicable: 'Not applicable',
    },
    workflowEvaluation: 'Evaluate workflow',
    workflowProgress: {
      score: 'Reading score',
      export: 'Exporting from Controller',
      transfer: 'Preparing bundle',
      import: 'Importing into Insight',
    },
    noObservableSessions: 'This run has no observable sessions',
    emptyWorkspace: 'Workspace is empty',
    openFile: 'Open File',
    folderNameInput: 'Folder name',
    deleteFolder: 'Delete Folder',
    deleteFolderMessage: 'This permanently deletes the folder and everything in it.',
    deleteFolderDrafts: 'Unsaved changes in this folder will also be discarded.',
    copyPath: 'Copy Path',
    copyRelativePath: 'Copy Relative Path',
    invalidEntryName: 'Enter a name without path separators.',
    newFile: 'New File',
    newFolder: 'New Folder',
    renameFile: 'Rename',
    deleteFile: 'Delete',
    fileNameInput: 'File name',
    deleteFileMessage: 'This permanently deletes the file.',
    saveBeforeFileAction: 'Save or discard the file’s unsaved changes first.',
    waitForFileOperation: 'Wait for the current file operation to finish and try again.',
    runProgramPath: 'Program file',
    workflowFileRequired: 'Open a workflow file or enter its path in Program file.',
    graphDefault: 'Use Graph configuration',
    graphReviewer: 'Reviewer',
    enabled: 'Enabled',
    disabled: 'Disabled',
    runConfig: 'Run configuration',
    runtime: 'Runtime',
    runLabel: 'Run label',
    runLabelPlaceholder: 'Defaults to the file name',
    graphVariables: 'Workflow variables',
    addGraphVariable: 'Add variable',
    paramKeyPlaceholder: 'Key',
    paramValuePlaceholder: 'Value',
    maxParallel: 'Max parallel',
    removeGraphVariable: 'Remove variable',
    agentRuntime: 'Agent runtime',
    sessionPrompt: 'Prompt',
    sessionModel: 'Model',
    sessionSelectModel: 'Select a model',
    sessionModelsLoading: 'Loading models…',
    sessionModelsUnavailable: 'Could not load models',
    sessionModelsEmpty: 'No models available for this runtime',
    sessionSystemPrompt: 'System prompt',
    sessionMaxIterations: 'Max iterations',
    prompt: 'Prompt',
    promptPlaceholder: 'Optional initial prompt for the workflow',
    providers: 'Providers',
    providersDescription:
      `Configure the ${EXECUTION_BACKEND_NAME} model provider keys and endpoints ` + 'used by session runs.',
    providerKey: 'API key',
    providerKeyRequired: 'Enter an API key.',
    providerSaveFailed: 'Could not save the model provider.',
    providerActivateFailed: 'Could not activate the model provider.',
    providerModel: 'Model',
    providerBaseUrl: 'Base URL',
    providerRuntime: 'Runtime',
    providerActive: 'Use',
    providerValidated: 'Validated',
    providerFailed: 'Validation failed',
    providerUntested: 'Untested',
    addProvider: 'Add provider',
    testKey: 'Test',
    saveProviders: 'Save providers',
    providerTestPassed: 'Test passed',
    providerTestFailed: 'Test failed',
    providerSaved: 'Providers saved',
    providerDeleted: 'Provider deleted',
    providerName: 'Display name',
    providersExisting: 'Existing providers',
    add: 'Add',
  },
};

export const localeOptions: Array<{ id: LocaleId; label: string }> = [
  { id: 'zh-CN', label: '中文' },
  { id: 'en-US', label: 'English' },
];
