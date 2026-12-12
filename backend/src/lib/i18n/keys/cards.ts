import { flattenKeys } from '../text';

/**
 * Every message key an action card sends: the title, the verb, the rows, the
 * checks, the fields, the fixes and the note shown once the change is done.
 *
 * An emitter takes its keys from here and nowhere else, so what is sent cannot
 * drift from what the message files hold.
 */
export const KEYS = {
  verb: {
    approve: 'server.cards.verb.approve',
    acknowledge: 'server.cards.verb.acknowledge',
    createInvite: 'server.cards.verb.createInvite',
    resendInvite: 'server.cards.verb.resendInvite',
    signOut: 'server.cards.verb.signOut',
    suspend: 'server.cards.verb.suspend',
    reactivate: 'server.cards.verb.reactivate',
    deleteAccount: 'server.cards.verb.deleteAccount',
    switchMode: 'server.cards.verb.switchMode',
    createWorkOrder: 'server.cards.verb.createWorkOrder',
    stopAi: 'server.cards.verb.stopAi',
    widen: 'server.cards.verb.widen',
    keep: 'server.cards.verb.keep',
    undo: 'server.cards.verb.undo',
  },
  title: {
    invite: 'server.cards.title.invite',
    edit: 'server.cards.title.edit',
    editNamed: 'server.cards.title.editNamed',
    resend: 'server.cards.title.resend',
    signOut: 'server.cards.title.signOut',
    suspend: 'server.cards.title.suspend',
    reactivate: 'server.cards.title.reactivate',
    deleteAccount: 'server.cards.title.deleteAccount',
    setMode: 'server.cards.title.setMode',
    setTiming: 'server.cards.title.setTiming',
    timingUndo: 'server.cards.title.timingUndo',
    limitRequest: 'server.cards.title.limitRequest',
    acknowledge: 'server.cards.title.acknowledge',
    workOrder: 'server.cards.title.workOrder',
    stop: 'server.cards.title.stop',
    shifts: 'server.cards.title.shifts',
    leave: 'server.cards.title.leave',
    leaveNamed: 'server.cards.title.leaveNamed',
    assign: 'server.cards.title.assign',
    assignTo: 'server.cards.title.assignTo',
    assignRemove: 'server.cards.title.assignRemove',
  },
  row: {
    name: 'server.cards.row.name',
    username: 'server.cards.row.username',
    role: 'server.cards.row.role',
    zone: 'server.cards.row.zone',
    zones: 'server.cards.row.zones',
    title: 'server.cards.row.title',
    phone: 'server.cards.row.phone',
    permissions: 'server.cards.row.permissions',
    invite: 'server.cards.row.invite',
    sessions: 'server.cards.row.sessions',
    account: 'server.cards.row.account',
    alert: 'server.cards.row.alert',
    note: 'server.cards.row.note',
    incident: 'server.cards.row.incident',
    team: 'server.cards.row.team',
    from: 'server.cards.row.from',
    to: 'server.cards.row.to',
    autonomy: 'server.cards.row.autonomy',
    aiChanges: 'server.cards.row.aiChanges',
    junctionMode: 'server.cards.row.junctionMode',
    timing: 'server.cards.row.timing',
    timingPhase: 'server.cards.row.timingPhase',
    yellow: 'server.cards.row.yellow',
    allred: 'server.cards.row.allred',
    cycle: 'server.cards.row.cycle',
    wait: 'server.cards.row.wait',
    busiestLoad: 'server.cards.row.busiestLoad',
    limitRequest: 'server.cards.row.limitRequest',
    dayPerson: 'server.cards.row.dayPerson',
  },
  value: {
    none: 'server.cards.value.none',
    pending: 'server.cards.value.pending',
    newLink: 'server.cards.value.newLink',
    open: 'server.cards.value.open',
    closed: 'server.cards.value.closed',
    suspended: 'server.cards.value.suspended',
    active: 'server.cards.value.active',
    uncovered: 'server.cards.value.uncovered',
    deleted: 'server.cards.value.deleted',
    acknowledged: 'server.cards.value.acknowledged',
    workOrderDrafted: 'server.cards.value.workOrderDrafted',
    on: 'server.cards.value.on',
    off: 'server.cards.value.off',
    reverted: 'server.cards.value.reverted',
    mode: 'server.cards.value.mode',
    template: 'server.cards.value.template',
    shift: 'server.cards.value.shift',
    role: 'server.cards.value.role',
    zoneRole: 'server.cards.value.zoneRole',
    accountStatus: 'server.cards.value.accountStatus',
    day: 'server.cards.value.day',
    seconds: 'server.cards.value.seconds',
    secondsSteps: 'server.cards.value.secondsSteps',
    nearCapacity: 'server.cards.value.nearCapacity',
    overCapacity: 'server.cards.value.overCapacity',
    permissions: 'server.cards.value.permissions',
    zones: 'server.cards.value.zones',
  },
  field: {
    username: 'server.cards.field.username',
    usernamePlaceholder: 'server.cards.field.usernamePlaceholder',
    roleIn: 'server.cards.field.roleIn',
    inviteEmail: 'server.cards.field.inviteEmail',
    emailPlaceholderNoName: 'server.cards.field.emailPlaceholderNoName',
  },
  check: {
    noMaintainer: 'server.cards.check.noMaintainer',
    noZone: 'server.cards.check.noZone',
    noJunction: 'server.cards.check.noJunction',
    noPhase: 'server.cards.check.noPhase',
    twoPrimaries: 'server.cards.check.twoPrimaries',
    backupExists: 'server.cards.check.backupExists',
    usernameNeeded: 'server.cards.check.usernameNeeded',
    usernameTaken: 'server.cards.check.usernameTaken',
    usernameFree: 'server.cards.check.usernameFree',
    emailRegistered: 'server.cards.check.emailRegistered',
    permissions: 'server.cards.check.permissions',
    loses: 'server.cards.check.loses',
    nothingChanges: 'server.cards.check.nothingChanges',
    runsAsYou: 'server.cards.check.runsAsYou',
    alreadyAccepted: 'server.cards.check.alreadyAccepted',
    oldLinkStops: 'server.cards.check.oldLinkStops',
    tokensStop: 'server.cards.check.tokensStop',
    alreadySuspended: 'server.cards.check.alreadySuspended',
    releasesLocks: 'server.cards.check.releasesLocks',
    assignmentsStay: 'server.cards.check.assignmentsStay',
    notSuspended: 'server.cards.check.notSuspended',
    restoredZones: 'server.cards.check.restoredZones',
    restoredNoZone: 'server.cards.check.restoredNoZone',
    auditKept: 'server.cards.check.auditKept',
    cannotBeUndone: 'server.cards.check.cannotBeUndone',
    normalPath: 'server.cards.check.normalPath',
    recentChange: 'server.cards.check.recentChange',
    alreadyThatMode: 'server.cards.check.alreadyThatMode',
    aiOutsideScope: 'server.cards.check.aiOutsideScope',
    aiModeMax: 'server.cards.check.aiModeMax',
    outsideLimits: 'server.cards.check.outsideLimits',
    shortestLonger: 'server.cards.check.shortestLonger',
    largeChange: 'server.cards.check.largeChange',
    cooldown: 'server.cards.check.cooldown',
    insideLimits: 'server.cards.check.insideLimits',
    timingOff: 'server.cards.check.timingOff',
    modeOff: 'server.cards.check.modeOff',
    workOrderOff: 'server.cards.check.workOrderOff',
    preferOff: 'server.cards.check.preferOff',
    waveOff: 'server.cards.check.waveOff',
    ruleOff: 'server.cards.check.ruleOff',
    unknownPhase: 'server.cards.check.unknownPhase',
    shortGreen: 'server.cards.check.shortGreen',
    longCycle: 'server.cards.check.longCycle',
    modeAi: 'server.cards.check.modeAi',
    modeAdaptive: 'server.cards.check.modeAdaptive',
    aiRangePulled: 'server.cards.check.aiRangePulled',
    adminsNotified: 'server.cards.check.adminsNotified',
    nextCycle: 'server.cards.check.nextCycle',
    needsMode: 'server.cards.check.needsMode',
    needsManual: 'server.cards.check.needsManual',
    needsControl: 'server.cards.check.needsControl',
    networkWide: 'server.cards.check.networkWide',
    incidentOutsideZones: 'server.cards.check.incidentOutsideZones',
    nothingToUndo: 'server.cards.check.nothingToUndo',
    noRequest: 'server.cards.check.noRequest',
    requestGone: 'server.cards.check.requestGone',
    alertUnavailable: 'server.cards.check.alertUnavailable',
    alertAlready: 'server.cards.check.alertAlready',
    alertKept: 'server.cards.check.alertKept',
    partOfIncident: 'server.cards.check.partOfIncident',
    incidentGone: 'server.cards.check.incidentGone',
    inboxDraft: 'server.cards.check.inboxDraft',
    everythingReverts: 'server.cards.check.everythingReverts',
    junctionsKeepRunning: 'server.cards.check.junctionsKeepRunning',
    unknownMaintainers: 'server.cards.check.unknownMaintainers',
    weekOk: 'server.cards.check.weekOk',
    rest: 'server.cards.check.rest',
    coverGoes: 'server.cards.check.coverGoes',
    coverStill: 'server.cards.check.coverStill',
    coverLeft: 'server.cards.check.coverLeft',
    leaveOrder: 'server.cards.check.leaveOrder',
    leaveClash: 'server.cards.check.leaveClash',
    noShiftBooked: 'server.cards.check.noShiftBooked',
    suspendedCoversNothing: 'server.cards.check.suspendedCoversNothing',
    inviteNotAccepted: 'server.cards.check.inviteNotAccepted',
    zoneCovers: 'server.cards.check.zoneCovers',
  },
  fix: {
    swap: 'server.cards.fix.swap',
  },
  done: {
    recorded: 'server.cards.done.recorded',
    inviteExpires: 'server.cards.done.inviteExpires',
    linkShownOnce: 'server.cards.done.linkShownOnce',
    accountDeleted: 'server.cards.done.accountDeleted',
    waitingInbox: 'server.cards.done.waitingInbox',
  },
} as const;

export const KEY_LIST = flattenKeys(KEYS);

/**
 * The parameters of a message that lists a variable number of things: one slot
 * per item, and one parameter per slot saying whether another follows it, so
 * the separator comes from the message file rather than from the server.
 *
 * Every slot is always sent, empty ones included: a message that names a
 * placeholder with no parameter falls back to English.
 */
export function slotParams(opts: {
  /** The parameter name each item fills, without its number. */
  names: string[];
  items: Array<Record<string, string | number>>;
  max: number;
  /** The parameter name that carries the separator after a slot. */
  sep: string;
}): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  for (let i = 1; i <= opts.max; i += 1) {
    const item = opts.items[i - 1];
    for (const name of opts.names) params[`${name}${i}`] = item?.[name] ?? '';
    if (i < opts.max) params[`${opts.sep}${i}`] = opts.items.length > i ? 'more' : '';
  }
  return params;
}
