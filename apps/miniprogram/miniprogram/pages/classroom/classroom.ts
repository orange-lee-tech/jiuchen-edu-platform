import { enableNativeShare, disableNativeShare, friendShare, timelineShare } from '../../utils/native-share'
import { getSavedAuthResult } from '../../utils/auth'
import {getReadOnlyContext,isReadOnly} from '../../utils/read-only-context'
import { INITIAL_SHELL, loginFor, observeSlot, openPage, shellView } from '../../utils/navigation'
import { currentWeekFromStart, teachingWeekDays } from '../../utils/schedule-view'
import { initialPlanView, type PlanNavigationIntent } from '../../utils/plan-navigation-intent'
import { normalizePlanDraft } from '../../utils/plan-editor-form'
import { resolveCurrentStage } from '../../utils/current-stage'
import {
  ApiRequestError,
  friendlyRequestError,
  getClassroomStages,
  getLatestScheduleImport,
  getMyClassroom,
  getCurrentStageSuggestion,
  setCurrentClassroomStage,
  saveMyClassroomPlan,
  deleteMyClassroomPlan,
  type ClassroomCoachingRecord,
  type ClassroomMentor,
  type ClassroomPlan,
  type ClassroomPlanType,
  type ClassroomStage,
  type PlanEditorItem,
  type ParsedSchedule,
} from '../../utils/request'

function stageErrorMessage(error: unknown) {
  if (error instanceof ApiRequestError && (error.code === 'backend_version_mismatch' || ((error.statusCode === 404 || error.statusCode === 405) && error.code !== 'student_profile_not_bound')))
    return '当前服务尚未支持学期校准，请联系管理员更新服务'
  if (error instanceof ApiRequestError && error.statusCode >= 500)
    return '学期服务暂不可用，请联系管理员核查'
  const fallback = error instanceof ApiRequestError
    ? error.statusCode === 404 || error.statusCode === 405
      ? '当前服务尚未支持学期校准，请联系管理员更新服务'
      : error.statusCode === 403 ? '当前身份无权校准学期，请返回本人学员身份'
        : error.statusCode === 409 ? '学期状态有变化，请重新读取档案后再选择'
          : error.statusCode >= 500 ? '学期服务暂不可用，请联系管理员核查'
            : '学期校准未完成，请保留页面并联系客服'
    : '学期校准未完成，请保留页面并联系客服'
  return friendlyRequestError(error, fallback)
}

function logStageFailure(operation: 'load' | 'suggest' | 'save' | 'verify', error: unknown) {
  console.warn('Academic stage request failed.', {
    operation, statusCode: error instanceof ApiRequestError ? error.statusCode : 0,
    code: error instanceof ApiRequestError && /^[a-z][a-z0-9_]{0,79}$/.test(error.code) ? error.code : 'unknown_error',
  })
}

type PlanCard = {
  id: string | null
  type: ClassroomPlanType
  title: string
  progress: string
  revisionStatus: 'none' | 'pending' | 'approved'
  items: Array<{ id: string; name: string; target: string | null; dueDate: string | null; status: PlanEditorItem['status'] }>
  sources: Array<{ id: string; source: 'personal' | 'formal'; title: string; items: PlanCard['items'] }>
}
type InlinePlanDraft = { owner: string; stageCode: string; type: ClassroomPlanType; title: string; items: PlanEditorItem[]; revisionStatus: PlanCard['revisionStatus']; sourcePlanId?: string; sourceKind?: 'personal' | 'formal' }

const PLAN_CARDS: Record<ClassroomPlanType, Pick<PlanCard, 'type' | 'title'>> = {
  gpa: { type: 'gpa', title: '课程成绩计划' },
  english: { type: 'english', title: '英语计划' },
  competition: { type: 'competition', title: '竞赛计划' },
  research: { type: 'research', title: '科研计划' },
  internship: { type: 'internship', title: '实习规划' },
  custom: { type: 'custom', title: '自定义规划' },
}

const FALLBACK_STAGES: ClassroomStage[] = [
  { code: 'freshman-fall', label: '大一上', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'freshman-winter', label: '大一寒假', mode: 'holiday', description: '假期 · 英语、竞赛规划', planTypes: ['english', 'competition'] },
  { code: 'freshman-spring', label: '大一下', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'freshman-summer', label: '大一暑假', mode: 'holiday', description: '假期 · 英语、竞赛规划', planTypes: ['english', 'competition'] },
  { code: 'sophomore-fall', label: '大二上', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'sophomore-winter', label: '大二寒假', mode: 'holiday', description: '假期 · 英语、竞赛规划', planTypes: ['english', 'competition'] },
  { code: 'sophomore-spring', label: '大二下', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'sophomore-summer', label: '大二暑假', mode: 'holiday', description: '假期 · 英语、竞赛规划', planTypes: ['english', 'competition'] },
  { code: 'junior-fall', label: '大三上', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'junior-winter', label: '大三寒假', mode: 'holiday', description: '假期 · 英语、竞赛规划', planTypes: ['english', 'competition'] },
  { code: 'junior-spring', label: '大三下', mode: 'term', description: '正常学期 · GPA、英语、竞赛、科研', planTypes: ['gpa', 'english', 'competition', 'research'] },
  { code: 'junior-summer', label: '大三暑假', mode: 'holiday', description: '本阶段暂未配置可编辑计划', planTypes: [] },
  { code: 'senior-fall', label: '大四上', mode: 'internship', description: '大四阶段 · 实习规划', planTypes: ['internship'] },
  { code: 'senior-winter', label: '大四寒假', mode: 'internship', description: '大四寒假 · 实习规划', planTypes: ['internship'] },
  { code: 'senior-spring', label: '大四下', mode: 'internship', description: '大四阶段 · 实习规划', planTypes: ['internship'] },
]

function emptyStageView(stage: ClassroomStage, index: number) {
  return {
    currentStage: index,
    currentStageCode: stage.code,
    currentStageLabel: stage.label,
    stageDescription: stage.description,
    plans: [] as PlanCard[],
    showGuidance: stage.mode !== 'internship',
    guidanceRecordsReady: true,
    mentors: [] as ClassroomMentor[],
    records: [] as Array<ClassroomCoachingRecord & { dateLabel: string }>,
  }
}
function stageLabels(stages: ClassroomStage[]) {
  return stages.map(s => ({ ...s, yearLabel: s.label.slice(0, 2), periodLabel: s.label.slice(2) }))
}
function toPlanCard(plan: ClassroomPlan): PlanCard {
  const template = PLAN_CARDS[plan.type]
  const allItems = plan.sources?.length ? plan.sources.flatMap(source => source.items) : plan.items
  const completed = allItems.filter((item) => item.status === 'done').length
  return {
    ...template,
    id: plan.id,
    title: plan.title,
    progress: allItems.length ? `${completed} / ${allItems.length}` : '',
    revisionStatus: plan.revisionStatus || (plan.id ? 'approved' : 'none'),
    items: plan.items.map(item => ({ id: item.id, name: item.name, target: item.target, dueDate: item.dueDate ?? null, status: item.status })),
    sources: (plan.sources || []).map(source => ({ id: source.id, source: source.source, title: source.title,
      items: source.items.map(item => ({ id: item.id, name: item.name, target: item.target, dueDate: item.dueDate ?? null, status: item.status })) })),
  }
}

Page({
  onShareAppMessage() { return friendShare('pages/classroom/classroom', this) },
  onShareTimeline() { return timelineShare('pages/classroom/classroom', this) },

  data: {
    ...INITIAL_SHELL,
    mode: 'guest' as 'guest' | 'unbound' | 'student' | 'teacher',
    loading: false,
    loadError: '',
    studentName: '',
    weekExpanded: false,
    weekLoading: false, weekError: '', weekState: 'missing', weekLabel: '',
    currentTeachingWeek: 0, selectedTeachingWeek: 0,
    weekOptions: Array.from({ length: 20 }, (_, index) => ({ week: index + 1, label: `第${index + 1}周` })),
    weekScrollTarget: '',
    weekDays: [] as ReturnType<typeof teachingWeekDays>,
    stages: stageLabels(FALLBACK_STAGES),
    stageScrollTarget: 'semester-freshman-fall', actualStageLabel: '待确认',
    actualStageCode: '', actualStageKnown: false, stageMode: null as 'auto' | 'manual' | null, stageModeKnown: false, stageNotice: '', stageScheduleSafe: false,
    stageChangeBusy: false, stageCalibrationMode: false, stageSaveError: '',
    semesterSettingsOpen: false,
    expandedPlanType: '',
    inlinePlanDraft: null as InlinePlanDraft | null,
    inlinePlanNeedsResume: false,
    detachedPlanDrafts: [] as InlinePlanDraft[],
    inlinePlanSaving: false,
    inlinePlanError: '',
    bindingHelpOpen: false,
    stageSuggestion: null as { code: string; label: string; expectedStage: string | null; expectedMode: 'auto' | 'manual' | null } | null,
    ...emptyStageView(FALLBACK_STAGES[0], 0),
  },

  stopShell: undefined as (() => void) | undefined,
  viewGeneration: 0,
  selectedOwner: '',
  weekRequest: 0,
  weekSchedule: null as ParsedSchedule | null,
  guestReturnPending: false,
  guestStagePending: '' as string,
  onShow() {
    enableNativeShare('pages/classroom/classroom', this);
    this.stopShell?.()
    this.setData({ weekExpanded: false })
    this.stopShell = observeSlot('plan', (state) => {
      this.setData(shellView(state))
      if (state.phase === 'ready') void this.initializeClassroom()
      else { this.viewGeneration += 1; this.weekRequest += 1; this.weekSchedule = null; this.setData({ plans: [], mentors: [], records: [], studentName: '', actualStageCode: '' }) }
    })
  },
  onHide() { disableNativeShare(this);
    const inlinePlanNeedsResume = this.data.inlinePlanNeedsResume || Boolean(this.data.inlinePlanDraft && !this.data.inlinePlanSaving && this.inlinePlanDirty())
    this.stopShell?.(); this.viewGeneration += 1; this.weekRequest += 1; this.weekSchedule = null
    this.setData({ shellPhase: 'loading', stageCalibrationMode: false, semesterSettingsOpen: false, stageSuggestion: null, inlinePlanNeedsResume })
  },
  onUnload() { disableNativeShare(this); this.stopShell?.() },

  async initializeClassroom() {
    const generation = ++this.viewGeneration
    // Suggestions are tied to the active student and must not survive role/account changes.
    this.setData({ stageSuggestion: null })
    const auth = getSavedAuthResult()
    const role=getReadOnlyContext()?.role||auth?.user.role
    const currentOwner = getReadOnlyContext()?.id || auth?.user.id || ''
    const resumedGuestStage = auth && this.guestReturnPending
      ? (this.data.inlinePlanDraft?.owner === 'guest' ? this.data.inlinePlanDraft.stageCode : this.guestStagePending) : undefined
    if (auth && this.guestReturnPending && this.data.inlinePlanDraft?.owner === 'guest') {
      this.setData({ inlinePlanDraft: { ...this.data.inlinePlanDraft, owner: currentOwner }, inlinePlanNeedsResume: true })
      this.guestReturnPending = false
    }
    if (auth && this.guestReturnPending) this.guestReturnPending = false
    this.separateInlineDraftForIdentity(currentOwner || 'guest', isReadOnly())
    if (!auth) {
      const stage = FALLBACK_STAGES[0]
      this.selectedOwner = 'guest'
      this.setData({ ...emptyStageView(stage, 0), mode: 'guest', studentName: '我的规划', actualStageCode: stage.code,
        actualStageLabel: stage.label, actualStageKnown: true, stageMode: null, stageModeKnown: false,
        stageScheduleSafe: false, showGuidance: false, mentors: [], records: [],
        weekState: 'missing', weekLabel: '', weekDays: [], currentTeachingWeek: 0, selectedTeachingWeek: 0,
        plans: [...stage.planTypes, 'custom' as ClassroomPlanType].map(type => toPlanCard({
          id: null, type, title: PLAN_CARDS[type].title, items: [], sources: [],
        })) })
      return
    }

    if (role === 'teacher' || role === 'staff' || role === 'admin') {
      this.setData({ mode: 'teacher', plans: [], mentors: [], records: [], actualStageCode: '', actualStageKnown: false, stageMode: null, stageModeKnown: false })
      return
    }

    if (role !== 'student' && role !== 'user') return
    const owner=getReadOnlyContext()?.id||auth.user.id
    let navigationIntent: PlanNavigationIntent | undefined
    try {
      navigationIntent = wx.getStorageSync('jiuchen-navigation-intent:plan') as PlanNavigationIntent | undefined
      if (navigationIntent) wx.removeStorageSync('jiuchen-navigation-intent:plan')
    } catch { /* Ignore stale or unavailable navigation state. */ }
    const sameOwner = this.selectedOwner === owner
    this.selectedOwner = owner
    const weekExpanded = initialPlanView(owner, navigationIntent) === 'week' || (sameOwner && this.data.weekExpanded)
    this.weekRequest += 1; this.weekSchedule = null
    this.setData({ weekExpanded, currentTeachingWeek: 0, selectedTeachingWeek: 0,
      weekOptions: Array.from({ length: 20 }, (_, index) => ({ week: index + 1, label: `第${index + 1}周` })),
      weekScrollTarget: '', weekState: 'missing', weekLabel: '', weekDays: [] })

    this.setData({ mode: role === 'student' ? 'student' : 'unbound', loading: true, loadError: '', studentName: '', actualStageKnown: false, stageModeKnown: false, plans: [], mentors: [], records: [] })
    let stageSuggestionError = ''
    try {
      const [stages, resolution] = await Promise.all([
        getClassroomStages().catch(() => FALLBACK_STAGES),
        isReadOnly() ? Promise.resolve(null) : resolveCurrentStage().catch(error => {
          logStageFailure('suggest', error)
          stageSuggestionError = stageErrorMessage(error)
          return null
        }),
      ])
      if (generation !== this.viewGeneration) return
      const browsingAnotherStage = sameOwner && this.data.currentStageCode !== this.data.actualStageCode
      const initial = await getMyClassroom(resumedGuestStage || (browsingAnotherStage ? this.data.currentStageCode : resolution?.stage || undefined))
      if (generation !== this.viewGeneration) return
      const stageChanged = Boolean(resolution && (initial.currentStage ?? initial.student?.currentStage) !== resolution.stage)
      const index = Math.max(
        0,
        stages.findIndex((stage) => stage.code === initial.stage.code),
      )
      const stage = stages[index] || initial.stage
      this.setData({
        stages: stageLabels(stages),
        stageScrollTarget: `semester-${stage.code}`,
        actualStageLabel: stages.find(item => item.code === (initial.currentStage ?? initial.student?.currentStage))?.label || '未设置',
        actualStageCode: initial.currentStage ?? initial.student?.currentStage ?? '',
        actualStageKnown: true,
        stageMode: resolution?.mode ?? null,
        stageModeKnown: Boolean(resolution),
        stageNotice: isReadOnly() ? '只读查看档案中保存的阶段。' : stageChanged ? '档案阶段已变化，请重新读取后核对。' : resolution?.notice || (resolution ? '' : stageSuggestionError),
        stageScheduleSafe: isReadOnly() || Boolean(resolution?.scheduleSafe && !stageChanged),
        ...emptyStageView(stage, index),
        studentName: initial.student?.name || '我的规划',
        plans: initial.plans.map((plan) => toPlanCard(plan)),
        showGuidance: initial.showGuidance,
        guidanceRecordsReady: initial.guidanceRecordsReady,
        mentors: initial.mentors,
        records: initial.records.map((record) => ({
          ...record,
          dateLabel: this.formatRecordDate(record.occurredAt),
        })),
        stageSaveError: '',
      }, () => { if (weekExpanded) wx.pageScrollTo({ selector: '.week-card', duration: 0 }) })
      const detachedDraft = !isReadOnly() ? this.data.detachedPlanDrafts.find(item => item.owner === owner && item.stageCode === stage.code) : undefined
      if (detachedDraft) this.setData({ inlinePlanDraft: detachedDraft, inlinePlanNeedsResume: true, expandedPlanType: detachedDraft.type,
        detachedPlanDrafts: this.data.detachedPlanDrafts.filter(item => item !== detachedDraft) })
      void this.loadCurrentWeek()
    } catch (error) {
      if (generation !== this.viewGeneration) return
      logStageFailure('load', error)
      this.setData({ loadError: '规划资料暂时无法加载，请重试。' })
    } finally {
      if (generation === this.viewGeneration) this.setData({ loading: false })
    }
  },

  async hydratePlanData(stageCode: string) {
    const generation = this.viewGeneration
    const result = await getMyClassroom(stageCode)
    if (this.data.currentStageCode !== stageCode || generation !== this.viewGeneration) return
    this.setData({
      studentName: result.student?.name || '我的规划',
      plans: result.plans.map((plan) => toPlanCard(plan)),
      showGuidance: result.showGuidance,
      guidanceRecordsReady: result.guidanceRecordsReady,
      mentors: result.mentors,
      records: result.records.map((record) => ({
        ...record,
        dateLabel: this.formatRecordDate(record.occurredAt),
      })),
    })
  },

  onStageChange(event: WechatMiniprogram.BaseEvent) {
    if (this.data.stageChangeBusy || this.data.inlinePlanSaving) return
    const code = String(event.currentTarget.dataset.code || '')
    const stages = this.data.stages as ClassroomStage[]
    const index = code ? stages.findIndex(item => item.code === code) : Number(event.currentTarget.dataset.index)
    const stage = stages[index]
    if (!stage) return
    if (this.data.inlinePlanDraft && this.inlinePlanDirty()) {
      this.confirmDiscardInlinePlan(() => this.applyStageChange(stage, index))
      return
    }
    this.applyStageChange(stage, index)
  },
  applyStageChange(stage: ClassroomStage, index: number) {
    if (this.data.inlinePlanDraft) this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, inlinePlanError: '', expandedPlanType: '' })
    if (this.data.stageCalibrationMode) {
      const expected = this.data.actualStageKnown ? (this.data.actualStageCode || null) : undefined
      const expectedMode = this.data.stageModeKnown ? this.data.stageMode : undefined
      this.setData({ stageScrollTarget: `semester-${stage.code}` })
      void this.saveCurrentStage(stage.code, expected, 'manual', expectedMode)
      return
    }
    this.setData({ ...emptyStageView(stage, index), stageCalibrationMode: false, stageScrollTarget: `semester-${stage.code}` })
    void this.reloadStage(stage.code)
  },
  onToggleStageCalibration() {
    if (isReadOnly() || this.data.stageChangeBusy || this.data.inlinePlanSaving) return
    const opening = !this.data.stageCalibrationMode
    this.setData({ stageCalibrationMode: opening, semesterSettingsOpen: opening })
  },
  onToggleSemesterSettings() { this.setData({ semesterSettingsOpen: !this.data.semesterSettingsOpen }) },
  onAcademicProfile() { if (!isReadOnly()) openPage('/pages/profile-edit/profile-edit') },
  async onReviewCurrentStage() {
    if (isReadOnly() || this.data.stageChangeBusy) return
    const generation = this.viewGeneration, owner = this.selectedOwner
    this.setData({ stageChangeBusy: true })
    try {
      const result = await getCurrentStageSuggestion()
      if (generation !== this.viewGeneration || owner !== this.selectedOwner) return
      const stage = (this.data.stages as ClassroomStage[]).find(item => item.code === result.suggestedStage)
      if (!stage) {
        this.setData({ stageSuggestion: { code: '', label: '无法根据入学年份确定建议阶段，请补充资料或手动选择。', expectedStage: result.currentStage, expectedMode: result.mode === 'auto' || result.mode === 'manual' ? result.mode : null } })
      } else if (stage.code === result.currentStage && result.mode === 'auto') {
        wx.showToast({ title: '当前阶段与建议一致', icon: 'none' })
      } else {
        this.setData({ stageSuggestion: { code: stage.code, label: `按入学年份建议为${stage.label}。如有休学或其他学制，请手动选择实际阶段。`, expectedStage: result.currentStage, expectedMode: result.mode === 'auto' || result.mode === 'manual' ? result.mode : null } })
      }
    } catch (error) {
      if (generation === this.viewGeneration && owner === this.selectedOwner) {
        logStageFailure('suggest', error)
        this.setData({ stageSaveError: stageErrorMessage(error) })
        wx.showToast({ title: this.data.stageSaveError, icon: 'none' })
      }
    }
    finally { this.setData({ stageChangeBusy: false }) }
  },
  onApplyStageSuggestion() {
    const suggestion = this.data.stageSuggestion
    if (!suggestion?.code || isReadOnly() || this.data.stageChangeBusy) return
    this.setData({ stageSuggestion: null })
    void this.saveCurrentStage(suggestion.code, suggestion.expectedStage, 'auto', suggestion.expectedMode)
  },
  onDismissStageSuggestion() { this.setData({ stageSuggestion: null }) },
  onSetViewedStage() {
    if (isReadOnly() || this.data.stageChangeBusy) return
    const code = this.data.currentStageCode, expected = this.data.actualStageKnown ? (this.data.actualStageCode || null) : undefined
    const expectedMode = this.data.stageModeKnown ? this.data.stageMode : undefined
    const generation = this.viewGeneration, owner = this.selectedOwner
    wx.showModal({ title: '设为当前阶段', content: `确认将${this.data.currentStageLabel}设为当前阶段？历史计划和课表会保留。`,
      success: outcome => { if (outcome.confirm && generation === this.viewGeneration && owner === this.selectedOwner) void this.saveCurrentStage(code, expected, 'manual', expectedMode) } })
  },
  onKeepCurrentStage() {
    if (isReadOnly() || this.data.stageChangeBusy || !this.data.actualStageCode) return
    const code = this.data.actualStageCode, mode = this.data.stageModeKnown ? this.data.stageMode : undefined, generation = this.viewGeneration, owner = this.selectedOwner
    wx.showModal({ title: '保持手动阶段', content: '将已保存的阶段设为手动模式，之后可随时修改。',
      success: outcome => { if (outcome.confirm && generation === this.viewGeneration && owner === this.selectedOwner) void this.saveCurrentStage(code, code, 'manual', mode) } })
  },
  async saveCurrentStage(code: string, expected: string | null | undefined, mode: 'auto' | 'manual' = 'manual', expectedMode?: 'auto' | 'manual' | null) {
    if (!getSavedAuthResult()) { this.guestReturnPending = true; this.guestStagePending = code; wx.showToast({ title: '登录后可保存当前阶段', icon: 'none' }); loginFor('pages/classroom/classroom', {}, true, null); return }
    if (this.data.stageChangeBusy || this.data.inlinePlanSaving || isReadOnly()) return
    if (this.data.inlinePlanDraft && this.inlinePlanDirty()) {
      this.confirmDiscardInlinePlan(() => void this.saveCurrentStage(code, expected, mode, expectedMode))
      return
    }
    const generation = this.viewGeneration, owner = this.selectedOwner
    let operation: 'save' | 'verify' = 'save'
    this.setData({ stageChangeBusy: true, stageSaveError: '' })
    try {
      const modeToCheck = expectedMode === undefined ? (this.data.stageModeKnown ? this.data.stageMode : undefined) : expectedMode
      const options = { mode, ...(modeToCheck !== undefined ? { expectedMode: modeToCheck } : {}), ...(mode === 'auto' ? { confirmAuto: true } : {}) }
      const result = await setCurrentClassroomStage(code, expected, options)
      if (generation !== this.viewGeneration || owner !== this.selectedOwner) return
      if (!result.ok || result.currentStage !== code || result.mode !== mode) throw new ApiRequestError(409, 'stage_save_response_invalid')
      operation = 'verify'
      const confirmed = await getCurrentStageSuggestion()
      if (generation !== this.viewGeneration || owner !== this.selectedOwner) return
      if (!confirmed.ok || confirmed.currentStage !== code || confirmed.mode !== mode) throw new ApiRequestError(409, 'current_stage_changed')
      const index = (this.data.stages as ClassroomStage[]).findIndex(item => item.code === confirmed.currentStage)
      if (index < 0) throw new ApiRequestError(409, 'stage_save_response_invalid')
      this.setData({ ...emptyStageView(this.data.stages[index], index), stageScrollTarget: `semester-${this.data.stages[index].code}`, stageCalibrationMode: false, semesterSettingsOpen: false })
      const refreshedGeneration = this.viewGeneration + 1
      await this.initializeClassroom()
      if (owner !== this.selectedOwner || refreshedGeneration !== this.viewGeneration) return
      if (this.data.actualStageKnown && this.data.stageModeKnown && this.data.actualStageCode === code && this.data.stageMode === mode) {
        wx.showToast({ title: '当前阶段已更新', icon: 'success' })
      } else {
        this.setData({ stageSaveError: '学期已保存并核实，但规划页面尚未同步，请重新读取档案' })
      }
    } catch (error) {
      if (generation === this.viewGeneration && owner === this.selectedOwner) {
        logStageFailure(operation, error)
        const reason = stageErrorMessage(error)
        this.setData({ stageSaveError: operation === 'verify' ? `保存请求已受理，暂未核实结果。${reason}` : reason })
        wx.showToast({ title: this.data.stageSaveError, icon: 'none', duration: 3500 })
      }
    }
    finally { this.setData({ stageChangeBusy: false }) }
  },
  onReloadCurrentStage() { if (!this.data.stageChangeBusy) void this.initializeClassroom() },
  async reloadStage(stageCode: string) {
    if (!getSavedAuthResult()) {
      const stage = FALLBACK_STAGES.find(item => item.code === stageCode)
      if (stage) this.setData({ ...emptyStageView(stage, FALLBACK_STAGES.indexOf(stage)), plans: [...stage.planTypes, 'custom' as ClassroomPlanType]
        .map(type => toPlanCard({ id: null, type, title: PLAN_CARDS[type].title, items: [], sources: [] })) })
      return
    }
    const generation = this.viewGeneration
    this.setData({ loading: true, loadError: '' })
    try { await this.hydratePlanData(stageCode) }
    catch { if (generation === this.viewGeneration && this.data.currentStageCode === stageCode) this.setData({ loadError: '该阶段暂时无法加载，请重试。' }) }
    finally { if (generation === this.viewGeneration && this.data.currentStageCode === stageCode) this.setData({ loading: false }) }
  },

  onPlanTap(event: WechatMiniprogram.BaseEvent) {
    if (this.data.inlinePlanSaving) return
    const type = String(event.currentTarget.dataset.type || '')
    if (!type) return
    if (isReadOnly()) {
      this.setData({ expandedPlanType: this.data.expandedPlanType === type ? '' : type })
      return
    }
    if (this.data.inlinePlanDraft?.type === type) {
      if (this.data.inlinePlanNeedsResume) { this.setData({ inlinePlanNeedsResume: false }); return }
      const dirty = this.inlinePlanDirty()
      if (dirty) this.confirmDiscardInlinePlan(() => this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '' }))
      else this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '' })
      return
    }
    const open = () => this.openInlinePlan(type)
    if (this.data.inlinePlanDraft && this.inlinePlanDirty()) this.confirmDiscardInlinePlan(open)
    else open()
  },
  onPlanSourceTap(event: WechatMiniprogram.BaseEvent) {
    const type = String(event.currentTarget.dataset.type || '')
    const id = String(event.currentTarget.dataset.id || '')
    if (!type || !id) return
    if (this.data.inlinePlanDraft?.type === type && this.data.inlinePlanDraft.sourcePlanId === id) return
    const open = () => this.openInlinePlan(type, id)
    if (this.data.inlinePlanDraft && this.inlinePlanDirty()) this.confirmDiscardInlinePlan(open)
    else open()
  },
  openInlinePlan(type: string, sourcePlanId?: string) {
    const plan = (this.data.plans as PlanCard[]).find(item => item.type === type)
    if (!plan || isReadOnly()) return
    const source = sourcePlanId ? plan.sources?.find(item => item.id === sourcePlanId) : undefined
    this.setData({ inlinePlanDraft: {
      owner: this.selectedOwner, stageCode: this.data.currentStageCode, type: plan.type, title: source?.title || plan.title,
      revisionStatus: plan.revisionStatus,
      sourcePlanId: source?.id || plan.id || undefined,
      sourceKind: source?.source || plan.sources?.[0]?.source,
      items: (source?.items || plan.items).map(item => ({ name: item.name, target: item.target, dueDate: item.dueDate, status: item.status })),
    }, inlinePlanNeedsResume: false, expandedPlanType: type, inlinePlanError: '' })
  },
  inlinePlanDirty() {
    const draft = this.data.inlinePlanDraft
    if (!draft) return false
    const original = (this.data.plans as PlanCard[]).find(item => item.type === draft.type)
    if (!original) return true
    const source = original.sources?.find(item => item.id === draft.sourcePlanId)
    const simplify = (items: PlanEditorItem[]) => items.map(item => ({ name: item.name, target: item.target || null, dueDate: item.dueDate || null, status: item.status }))
    return draft.title !== (source?.title || original.title) || JSON.stringify(simplify(draft.items)) !== JSON.stringify(simplify(source?.items || original.items))
  },
  separateInlineDraftForIdentity(owner: string, forceSeparate = false) {
    const activeDraft = this.data.inlinePlanDraft
    if (!activeDraft || (!forceSeparate && activeDraft.owner === owner)) return
    const dirty = this.inlinePlanDirty()
    const detachedPlanDrafts = dirty && !this.data.detachedPlanDrafts.some(item => item.owner === activeDraft.owner && item.stageCode === activeDraft.stageCode && item.type === activeDraft.type)
      ? [...this.data.detachedPlanDrafts, activeDraft] : this.data.detachedPlanDrafts
    this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '', detachedPlanDrafts })
    if (dirty) wx.showModal({ title: '身份已切换', content: '上一个身份有未保存的计划修改。该草稿已隔离，不会提交到当前身份。是否确认丢弃？', confirmText: '丢弃草稿', cancelText: '暂时保留',
      success: result => { if (result.confirm) this.setData({ detachedPlanDrafts: this.data.detachedPlanDrafts.filter(item => item !== activeDraft) }) } })
  },
  confirmDiscardInlinePlan(continueAction: () => void) {
    const draft = this.data.inlinePlanDraft
    if (!draft) { continueAction(); return }
    const owner = this.selectedOwner, stage = this.data.currentStageCode
    wx.showModal({ title: '放弃未保存修改？', content: '当前计划有尚未保存的修改。继续操作会丢弃这些内容。', confirmText: '放弃修改', cancelText: '继续编辑',
      success: result => {
        if (result.confirm && this.selectedOwner === owner && this.data.currentStageCode === stage && this.data.inlinePlanDraft?.owner === owner) {
          this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '' })
          continueAction()
        }
      } })
  },
  onCancelInlinePlan() {
    if (!this.data.inlinePlanDraft) return
    if (this.inlinePlanDirty()) this.confirmDiscardInlinePlan(() => undefined)
    else this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '' })
  },
  onContinueInlinePlan() { if (this.data.inlinePlanDraft) this.setData({ inlinePlanNeedsResume: false }) },
  updateInlinePlan(change: Partial<Pick<InlinePlanDraft, 'title' | 'items'>>) {
    const draft = this.data.inlinePlanDraft
    if (!draft || isReadOnly()) return
    this.setData({ inlinePlanDraft: { ...draft, ...change }, inlinePlanError: '' })
  },
  onInlineTitleInput(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.updateInlinePlan({ title: event.detail.value }) },
  onInlineAddItem() {
    const draft = this.data.inlinePlanDraft
    if (!draft || isReadOnly()) return
    if (draft.items.length >= 50) { this.setData({ inlinePlanError: '计划最多添加 50 条任务' }); return }
    this.updateInlinePlan({ items: [...draft.items, { name: '', target: '', status: 'pending' }] })
  },
  onInlineItemInput(event: WechatMiniprogram.CustomEvent<{ index: number; field: string; value: string }>) {
    const draft = this.data.inlinePlanDraft, index = Number(event.detail.index)
    if (!draft || !draft.items[index] || !['name', 'target'].includes(event.detail.field)) return
    const items = [...draft.items]
    items[index] = { ...items[index], [event.detail.field]: event.detail.value }
    this.updateInlinePlan({ items })
  },
  onInlineStatusChange(event: WechatMiniprogram.CustomEvent<{ index: number; value: string }>) {
    const draft = this.data.inlinePlanDraft, index = Number(event.detail.index)
    const status = ['pending', 'in_progress', 'done'][Number(event.detail.value)] as PlanEditorItem['status'] | undefined
    if (!draft || !draft.items[index] || !status) return
    const items = [...draft.items]; items[index] = { ...items[index], status }; this.updateInlinePlan({ items })
  },
  onInlineDueDateChange(event: WechatMiniprogram.CustomEvent<{ index: number; value: string }>) {
    const draft = this.data.inlinePlanDraft, index = Number(event.detail.index)
    if (!draft || !draft.items[index]) return
    const items = [...draft.items]; items[index] = { ...items[index], dueDate: event.detail.value }; this.updateInlinePlan({ items })
  },
  onInlineClearDueDate(event: WechatMiniprogram.CustomEvent<{ index: number }>) {
    const draft = this.data.inlinePlanDraft, index = Number(event.detail.index)
    if (!draft || !draft.items[index]) return
    const items = [...draft.items]; items[index] = { ...items[index], dueDate: null }; this.updateInlinePlan({ items })
  },
  onInlineRemoveItem(event: WechatMiniprogram.CustomEvent<{ index: number }>) {
    const draft = this.data.inlinePlanDraft, index = Number(event.detail.index)
    if (!draft || !draft.items[index]) return
    const items = [...draft.items]; items.splice(index, 1); this.updateInlinePlan({ items })
  },
  async onSaveInlinePlan() {
    const draft = this.data.inlinePlanDraft
    if (!draft || isReadOnly() || this.data.inlinePlanSaving) return
    if (!getSavedAuthResult()) { this.guestReturnPending = true; wx.showToast({ title: '登录后可保存计划', icon: 'none' }); loginFor('pages/classroom/classroom', {}, true, null); return }
    if (draft.owner !== this.selectedOwner || draft.stageCode !== this.data.currentStageCode) {
      this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '身份或学期已变化，请重新打开计划。' }); return
    }
    const normalized = normalizePlanDraft(draft.title, draft.items)
    if (!normalized.ok) { this.setData({ inlinePlanError: normalized.message }); return }
    const generation = this.viewGeneration, owner = draft.owner, stage = draft.stageCode
    let saved = false
    this.setData({ inlinePlanSaving: true, inlinePlanError: '' })
    try {
      await saveMyClassroomPlan(stage, draft.type, { ...normalized.value, sourcePlanId: draft.sourcePlanId })
      saved = true
      if (generation !== this.viewGeneration || owner !== this.selectedOwner || stage !== this.data.currentStageCode || isReadOnly()) return
      await this.hydratePlanData(stage)
      if (generation !== this.viewGeneration || owner !== this.selectedOwner || stage !== this.data.currentStageCode) return
      this.setData({ inlinePlanDraft: null, inlinePlanNeedsResume: false, expandedPlanType: '', inlinePlanError: '' })
      wx.showToast({ title: '计划已保存', icon: 'success' })
    } catch (error) {
      if (generation === this.viewGeneration && owner === this.selectedOwner && stage === this.data.currentStageCode) {
        this.setData({ inlinePlanError: saved ? '计划已保存，但最新内容暂时未能重新读取。草稿仍保留，请重试读取。' : friendlyRequestError(error, '保存失败，草稿已保留，请重试') })
      }
    } finally {
      if (generation === this.viewGeneration && owner === this.selectedOwner) this.setData({ inlinePlanSaving: false })
    }
  },

  onDeleteInlinePlan() {
    const draft = this.data.inlinePlanDraft
    if (!draft?.sourcePlanId || draft.sourceKind !== 'personal' || isReadOnly() || this.data.inlinePlanSaving) return
    wx.showModal({ title: '删除个人计划？', content: '这份计划及其中任务将删除。正式学员计划和其他来源不会改变。',
      confirmText: '删除', success: result => {
        if (!result.confirm || this.data.inlinePlanDraft !== draft) return
        void this.deleteInlinePlan(draft)
      } })
  },
  async deleteInlinePlan(draft: InlinePlanDraft) {
    if (!draft.sourcePlanId) return
    const generation = this.viewGeneration
    this.setData({ inlinePlanSaving: true, inlinePlanError: '' })
    try {
      await deleteMyClassroomPlan(draft.stageCode, draft.type, draft.sourcePlanId)
      if (generation !== this.viewGeneration || this.data.inlinePlanDraft !== draft) return
      await this.hydratePlanData(draft.stageCode)
      this.setData({ inlinePlanDraft: null, expandedPlanType: '', inlinePlanNeedsResume: false })
      wx.showToast({ title: '个人计划已删除', icon: 'success' })
    } catch (error) {
      if (generation === this.viewGeneration && this.data.inlinePlanDraft === draft)
        this.setData({ inlinePlanError: friendlyRequestError(error, '删除失败，请重试') })
    } finally {
      if (generation === this.viewGeneration) this.setData({ inlinePlanSaving: false })
    }
  },

  onCurrentWeekSchedule() {
    this.setData({ weekExpanded: !this.data.weekExpanded })
  },
  onEditSchedule() {
    openPage('/pages/schedule-import/schedule-import?view=manage')
  },
  onTeachingWeekChange(event: WechatMiniprogram.BaseEvent) {
    const week = Number(event.currentTarget.dataset.week)
    if (!Number.isInteger(week) || week < 1 || week > this.data.weekOptions.length) return
    this.updateWeekSelection(week)
  },
  updateWeekSelection(week: number) {
    const schedule = this.weekSchedule
    const weekDays = teachingWeekDays(schedule, week)
    const hasCourses = weekDays.some(day => day.courses.length > 0)
    const canShow = Boolean(schedule && this.data.stageScheduleSafe && this.data.currentTeachingWeek)
    this.setData({ selectedTeachingWeek: week,
      weekScrollTarget: `teaching-week-${week}`,
      weekState: canShow ? (hasCourses ? 'ready' : 'empty') : this.data.weekState,
      weekDays: canShow ? weekDays : [] })
  },
  async loadCurrentWeek() {
    const generation = this.viewGeneration, request = ++this.weekRequest
    this.weekSchedule = null
    this.setData({ weekLoading: true, weekError: '', weekDays: [], currentTeachingWeek: 0, selectedTeachingWeek: 0 })
    try {
      // The current-week panel follows the student's actual stage, not the viewed stage.
      const stageCode = this.data.actualStageCode
      if (!this.data.stageScheduleSafe) {
        this.setData({ weekState: 'unknown', weekLabel: '当前学期待核对' })
        return
      }
      if (!stageCode) {
        this.setData({ weekState: 'unknown', weekLabel: '档案当前阶段待确认' })
        return
      }
      if (!/^(freshman|sophomore|junior|senior)-(fall|spring)$/.test(stageCode)) {
        this.setData({ weekState: 'holiday', weekLabel: '档案当前阶段没有学期课表' })
        return
      }
      const latest = await getLatestScheduleImport(stageCode)
      if (generation !== this.viewGeneration || request !== this.weekRequest) return
      if (latest?.schedule && latest.schedule.stageCode !== stageCode) {
        this.setData({ weekError: '课表阶段与档案当前阶段不一致，请核对课表' })
        return
      }
      const schedule = latest?.schedule || null
      const currentWeek = currentWeekFromStart(schedule?.termStartDate)
      const ownerStage = (this.data.stages as ClassroomStage[]).find(stage => stage.code === stageCode)
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
      const state = !schedule ? 'missing' : !currentWeek ? schedule.termStartDate && schedule.termStartDate > today ? 'before' : 'date' : 'empty'
      const weekLabel = currentWeek ? `${ownerStage?.label || '当前学期'} · 当前教学周：第 ${currentWeek} 周`
        : state === 'missing' ? '尚未导入课表' : state === 'before' ? '课表学期尚未开始' : '当前教学周待确认'
      const weekOptions = Array.from({ length: Math.max(20, currentWeek) }, (_, index) => ({ week: index + 1, label: `第${index + 1}周` }))
      const selectedWeek = currentWeek || 0
      this.weekSchedule = schedule
      this.setData({ weekState: state, weekLabel, currentTeachingWeek: currentWeek, weekOptions,
        selectedTeachingWeek: selectedWeek, weekScrollTarget: selectedWeek ? `teaching-week-${selectedWeek}` : '' })
      if (selectedWeek) this.updateWeekSelection(selectedWeek)
    } catch {
      if (generation === this.viewGeneration && request === this.weekRequest) this.setData({ weekError: '本周课表读取失败，请重试。' })
    } finally { if (generation === this.viewGeneration && request === this.weekRequest) this.setData({ weekLoading: false }) }
  },

  onTeacherWorkspace() {
    openPage('/pages/teacher-students/teacher-students')
  },

  onLogin() {
    loginFor('pages/profile-edit/profile-edit')
  },

  onBindIdentity() {
    openPage('/pages/profile-edit/profile-edit')
  },
  onToggleBindingHelp() { this.setData({ bindingHelpOpen: !this.data.bindingHelpOpen }) },
  onRetryPlan() {
    if (this.data.studentName) void this.reloadStage(this.data.currentStageCode)
    else void this.initializeClassroom()
  },

  formatRecordDate(value: string) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''
    return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  },

  onMentorTap(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index)
    const mentor = this.data.mentors[index] as ClassroomMentor | undefined
    if (!mentor) return
    wx.showModal({
      title: mentor.name,
      content: [mentor.title || '九辰辅导老师', mentor.bio || '老师介绍待完善。'].join('\n\n'),
      showCancel: false,
    })
  },
})
