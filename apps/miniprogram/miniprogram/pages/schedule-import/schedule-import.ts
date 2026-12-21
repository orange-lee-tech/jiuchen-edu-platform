import { enableNativeShare, disableNativeShare, friendShare, timelineShare } from '../../utils/native-share'
import {
  createScheduleImport,
  createManualScheduleImport,
  friendlyRequestError,
  getLatestScheduleImport,
  updateScheduleImport,
  updateScheduleFirstMonday,
  ApiRequestError,
  type ParsedSchedule,
  type ParsedScheduleCourse,
  getMyAcademicProfile,
  getMyCourseAcademicFacts,
  saveMyCourseAcademicFact,
  type CourseAcademicFact,
} from '../../utils/request'
import { getSavedAuthResult } from '../../utils/auth'
import { courseAssociationOptions, emptyFactDraft, factDraftFrom, factDraftError, GRADE_OPTIONS, sameCourseContext, saveCourseSteps } from './course-editor'
import { uploadAuthenticatedFile } from '../../utils/cloud-upload'
import { authorizePage, loginFor } from '../../utils/navigation'
import { currentWeekFromStart, weekMatches } from '../../utils/schedule-view'

// Date-only checks use UTC to avoid shifting the school week on a user's device.
function isMondayDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day && date.getUTCDay() === 1
}

function mondayDatesInMonth(year: number, month: number) {
  const first = new Date(Date.UTC(year, month, 1))
  const firstMonday = 1 + (8 - first.getUTCDay()) % 7
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const options: Array<{date: string; label: string}> = []
  for (let day = firstMonday; day <= days; day += 7) {
    const date = year + '-' + String(month + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0')
    options.push({date,label: String(month + 1).padStart(2,'0') + '月' + String(day).padStart(2,'0') + '日 · 周一'})
  }
  return options
}

const MAX_SPREADSHEET_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const DAY_OPTIONS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const TERM_OPTIONS = [
  { code: 'freshman-fall', label: '大一上' }, { code: 'freshman-spring', label: '大一下' },
  { code: 'sophomore-fall', label: '大二上' }, { code: 'sophomore-spring', label: '大二下' },
  { code: 'junior-fall', label: '大三上' }, { code: 'junior-spring', label: '大三下' },
  { code: 'senior-fall', label: '大四上' }, { code: 'senior-spring', label: '大四下' },
]
function hintTerm(enrollmentYear: number | null): string {
  if (!enrollmentYear) return '未填写入学年份，可前往「我的」补充。请自行选择课表归属学期。'
  const china = new Date(Date.now() + 8 * 3600000)
  const year = china.getUTCFullYear(), month = china.getUTCMonth() + 1
  const academicYear = month >= 9 ? year : year - 1
  const level = academicYear - enrollmentYear
  if (level < 0 || level > 3) return '当前日期与入学年份无法形成在读学期，请自行核对。'
  const label = ['大一','大二','大三','大四'][level] + (month >= 9 || month <= 1 ? '上' : '下')
  return '按入学年份粗略推算现在约处于「' + label + '」，但导入课表须由本人确认，系统不会代选。'
}

function sectionRange(value: string) {
  const nums = value.match(/\d+/g)?.map(Number) ?? []
  if (nums.length === 0) return { start: null, end: null }
  return { start: nums[0], end: nums[nums.length - 1] }
}

function emptyDraft(): ParsedScheduleCourse {
  return {
    name: '',
    day: '周一',
    dayIndex: 1,
    slot: '第1-2节',
    startSection: 1,
    endSection: 2,
    time: null,
    location: null,
    teacher: null,
    weeks: null,
    raw: '',
  }
}

Page({
  onShareAppMessage() { return friendShare('pages/schedule-import/schedule-import', this) },
  onShareTimeline() { return timelineShare('pages/schedule-import/schedule-import', this) },

  onUnload() { disableNativeShare(this) },
  onHide() { disableNativeShare(this) },
  data: {
    guestEditing: false,
    parsing: false,
    saving: false,
    saveError: '',
    showStagePicker: false,
    stageOptions: TERM_OPTIONS,
    stageChoice: '',
    stageChoiceLabel: '',
    sourceForStage: '' as '' | 'spreadsheet' | 'image' | 'manual' | 'reassign',
    stageHint: '正在读取入学年份…',
    fileName: '',
    importId: '',
    schedule: null as ParsedSchedule | null,
    visibleCourses: [] as ParsedScheduleCourse[],
    viewMode: 'current' as 'current' | 'all' | 'manage',
    termStartDate: '',
    mondayPickerOpen: false,
    mondayMonth: '',
    mondayOptions: [] as Array<{date:string;label:string}>,
    currentWeek: 0,
    currentWeekLabel: '未设置学期第一周',
    dayOptions: DAY_OPTIONS,
    editingIndex: -1,
    editing: false,
    courseDraft: emptyDraft(),
    courseSaving: false,
    courseSaveError: '',
    facts: [] as CourseAcademicFact[],
    factStageCode: '',
    factLoading: false,
    factReady: false,
    factDraft: emptyFactDraft(),
    factTouched: false,
    gradeOptions: GRADE_OPTIONS,
    gradeIndex: 0,
    associationOptions: [] as Array<{key: string; label: string}>,
  },

  entryAutoViewPending: false,
  editorOwner: '' as string,
  factsGeneration: 0,
  latestGeneration: 0,
  importGeneration: 0,
  onLoad(options: Record<string, string | undefined>) {
    if (!getSavedAuthResult()) {
      this.setData({ guestEditing: true, viewMode: 'manage', stageHint: '可先手动填写课程；保存或上传前需要登录。' })
      return
    }
    authorizePage('pages/schedule-import/schedule-import', options, () => this.initializeSchedule(options))
  },
  onShow() {
    enableNativeShare('pages/schedule-import/schedule-import', this);
    const owner = getSavedAuthResult()?.user.id || ''
    let identityChanged = false
    if (this.editorOwner && this.editorOwner !== owner) {
      identityChanged = true
      ++this.factsGeneration
      ++this.latestGeneration
      ++this.importGeneration
      this.setData({
        editing: false, editingIndex: -1, courseDraft: emptyDraft(),
        factDraft: emptyFactDraft(), factTouched: false, facts: [], factStageCode: '',
        factReady: false, factLoading: false, associationOptions: [],
        schedule: null, visibleCourses: [], importId: '', fileName: '',
        saving: false, parsing: false, courseSaving: false, saveError: '', courseSaveError: '',
        stageChoice: '', stageChoiceLabel: '', termStartDate: '',
      })
      void this.loadLatestSchedule()
    }
    this.editorOwner = owner
    if (owner && this.data.guestEditing) this.setData({ guestEditing: false,
      stageHint: '临时填写的课程仍在当前页面；请核对后再次点击保存。' })
    if (identityChanged) return
    // A page kept in the navigation stack can be shown after another edit.
    // Do not replace an in-progress import or unsaved local correction.
    if (this.data.importId && !this.data.parsing && !this.data.saving && !this.data.editing) void this.loadLatestSchedule()
  },
  initializeSchedule(options: Record<string, string | undefined>) {
    this.editorOwner = getSavedAuthResult()?.user.id || ''
    this.entryAutoViewPending = options.view === 'auto'
    const requested = options.view === 'manage' ? 'manage' : options.view === 'all' ? 'all' : 'current'
    this.setData({ viewMode: this.entryAutoViewPending ? 'all' : requested })
    void this.loadLatestSchedule()
    const owner = this.editorOwner
    void getMyAcademicProfile()
      .then(profile => {
        if (owner === (getSavedAuthResult()?.user.id || '')) this.setData({ stageHint: hintTerm(profile.enrollmentYear) })
      })
      .catch(() => {
        if (owner === (getSavedAuthResult()?.user.id || '')) this.setData({ stageHint: '入学年份尚未读取；导入前仍须本人确认归属学期。' })
      })
  },

  async loadLatestSchedule() {
    const owner = getSavedAuthResult()?.user.id || ''
    const generation = ++this.latestGeneration
    try {
      const latest = await getLatestScheduleImport()
      if (generation !== this.latestGeneration || owner !== (getSavedAuthResult()?.user.id || '')) return
      if (this.data.parsing || this.data.saving || this.data.editing) return
      if (!latest?.schedule) {
        const autoView = this.entryAutoViewPending
        this.entryAutoViewPending = false
        ++this.factsGeneration
        this.setData({ importId: '', fileName: '', schedule: null, termStartDate: '', stageChoice: '', stageChoiceLabel: '', facts: [], factStageCode: '', factReady: false, factLoading: false, associationOptions: [], ...(autoView ? { viewMode: 'manage' as const } : {}) })
        this.refreshVisibleCourses()
        return
      }

      const schedule = latest.schedule
      const autoView = this.entryAutoViewPending
      this.entryAutoViewPending = false
      this.setData({
        ...(autoView ? { viewMode: 'all' as const } : {}),
        importId: latest.id,
        fileName: latest.fileName,
        schedule,
        saveError: '',
        termStartDate: schedule.termStartDate || '',
        stageChoice: schedule.stageCode || '',
        stageChoiceLabel: TERM_OPTIONS.find(stage => stage.code === schedule.stageCode)?.label || '未归档的旧课表',
      })
      this.refreshVisibleCourses()
      if (schedule.stageCode) void this.loadFacts(schedule.stageCode)
    } catch (error) {
      if (generation !== this.latestGeneration || owner !== (getSavedAuthResult()?.user.id || '')) return
      this.setData({ saveError: friendlyRequestError(error, '课表读取失败，请重新进入或稍后重试') })
    }
  },

  async loadFacts(stageCode: string) {
    const owner = getSavedAuthResult()?.user.id || ''
    const importId = this.data.importId
    const generation = ++this.factsGeneration
    const expectedContext = { owner, importId, stageCode }
    const isCurrent = () => generation === this.factsGeneration && sameCourseContext(expectedContext, {
      owner: getSavedAuthResult()?.user.id || '', importId: this.data.importId,
      stageCode: this.data.schedule?.stageCode || '',
    })
    this.setData({ factLoading: true, factReady: false, factStageCode: stageCode, facts: [], associationOptions: [] })
    try {
      const facts = await getMyCourseAcademicFacts(stageCode)
      if (!isCurrent()) return
      this.setData({ facts, factLoading: false, factReady: true })
      if (this.data.editing) {
        if (!this.data.factTouched) this.setEditorFact(this.data.courseDraft.courseKey)
        else this.setData({ associationOptions: courseAssociationOptions(
          this.data.schedule?.courses || [], facts, this.data.courseDraft.courseKey, stageCode,
        ) })
      }
    } catch (error) {
      if (!isCurrent()) return
      this.setData({ factLoading: false, factReady: false, factStageCode: '', associationOptions: [], courseSaveError: friendlyRequestError(error, '课程成绩暂时无法读取，请稍后重试') })
    }
  },

  setEditorFact(courseKey?: string) {
    const stageCode = this.data.schedule?.stageCode || ''
    const facts = this.data.factReady && this.data.factStageCode === stageCode
      ? this.data.facts.filter(item => item.stageCode === stageCode) : []
    const fact = facts.find(item => item.courseKey === courseKey)
    const factDraft = factDraftFrom(fact)
    this.setData({
      factDraft,
      gradeIndex: GRADE_OPTIONS.findIndex(item => item.value === factDraft.gradeScale),
      associationOptions: this.data.factReady
        ? courseAssociationOptions(this.data.schedule?.courses || [], facts, courseKey, stageCode) : [],
    })
  },

  refreshVisibleCourses() {
    const schedule = this.data.schedule
    if (!schedule) {
      this.setData({
        visibleCourses: [],
        currentWeek: 0,
        currentWeekLabel: '未导入课表',
      })
      return
    }

    const currentWeek = currentWeekFromStart(schedule.termStartDate)
    const viewMode = this.data.viewMode
    const visibleCourses =
      viewMode === 'current' && currentWeek > 0
        ? schedule.courses.filter((course) => weekMatches(course.weeks, currentWeek))
        : viewMode === 'current'
          ? []
          : schedule.courses

    this.setData({
      visibleCourses,
      currentWeek,
      currentWeekLabel:
        currentWeek > 0
          ? `第 ${currentWeek} 周`
          : '请先设置本学期第一周周一',
    })
  },

  onViewModeTap(event: WechatMiniprogram.BaseEvent) {
    const mode = String(event.currentTarget.dataset.mode || '') as
      | 'current'
      | 'all'
      | 'manage'
    if (!['current', 'all', 'manage'].includes(mode)) return
    this.setData({ viewMode: mode }, () => this.refreshVisibleCourses())
  },

  onChooseSpreadsheet() { this.openStageSelection('spreadsheet') },
  onChooseImage() { this.openStageSelection('image') },
  onStartManualSchedule() { this.openStageSelection('manual') },
  openStageSelection(source: 'spreadsheet' | 'image' | 'manual') {
    if (this.data.saving || this.data.courseSaving || this.data.parsing) return
    this.setData({ showStagePicker: true, sourceForStage: source, stageChoice: '', stageChoiceLabel: '' })
  },
  onReassignStage() {
    if (!this.data.schedule || !this.data.importId || this.data.parsing || this.data.saving || this.data.courseSaving) return
    this.setData({showStagePicker:true,sourceForStage:'reassign',stageChoice:'',stageChoiceLabel:''})
  },
  onSelectStage(event: WechatMiniprogram.BaseEvent) {
    const code = String(event.currentTarget.dataset.code)
    const found = TERM_OPTIONS.find(stage => stage.code === code)
    if (found) this.setData({ stageChoice: found.code, stageChoiceLabel: found.label })
  },
  onDismissStage() {
    this.setData({ showStagePicker: false, sourceForStage: '', stageChoice: '' })
  },
  onConfirmStage() {
    if (this.data.saving || this.data.courseSaving || this.data.parsing) return
    if (!this.data.stageChoice) {
      wx.showToast({ title: '请先选择课表归属学期', icon: 'none' })
      return
    }
    const source = this.data.sourceForStage
    this.setData({ showStagePicker: false })
    if(source==='reassign') {
      const schedule=this.data.schedule
      if(schedule) void this.persistSchedule({...schedule,stageCode:this.data.stageChoice})
      return
    }
    if (source === 'manual') {
      const schedule: ParsedSchedule = { sourceType: 'manual', stageCode: this.data.stageChoice,
        courses: [], warnings: [], termStartDate: null }
      this.setData({ schedule, importId: '', fileName: '手动课表（未保存）',
        viewMode: 'manage', stageChoiceLabel: TERM_OPTIONS.find(item => item.code === this.data.stageChoice)?.label || '' })
      this.refreshVisibleCourses()
      // 手动模式直接弹出课程表单，避免用户以为按钮无效。
      this.onAddCourse()
      return
    }
    if (!getSavedAuthResult()) {
      wx.showToast({ title: '登录后可上传课表', icon: 'none' })
      loginFor('pages/schedule-import/schedule-import', {}, true, null)
      return
    }
    if (source === 'spreadsheet') this.chooseSpreadsheetFile()
    else if (source === 'image') this.chooseImageFile()
  },
  chooseSpreadsheetFile() {
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['xlsx', 'xls', 'csv'],
      success: (result) => {
        const file = result.tempFiles[0]
        if (!file) return
        void this.uploadAndParse(
          file.path,
          file.name || 'schedule.xlsx',
          'spreadsheet',
          file.size ?? 0,
        )
      },
    })
  },

  chooseImageFile() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (result) => {
        const file = result.tempFiles[0]
        if (!file) return
        const extension = file.tempFilePath.toLowerCase().includes('.png') ? 'png' : 'jpg'
        void this.uploadAndParse(
          file.tempFilePath,
          `schedule.${extension}`,
          'image',
          file.size ?? 0,
        )
      },
    })
  },

  async uploadAndParse(
    filePath: string,
    fileName: string,
    sourceType: 'spreadsheet' | 'image',
    fileSize = 0,
  ) {
    const owner = getSavedAuthResult()?.user.id || ''
    const generation = ++this.importGeneration
    ++this.latestGeneration
    ++this.factsGeneration
    try {
      const selectedStage = this.data.stageChoice
      if (!TERM_OPTIONS.some(stage => stage.code === selectedStage))
        throw new Error('请先确认课表归属学期')
      const maxBytes = sourceType === 'image' ? MAX_IMAGE_BYTES : MAX_SPREADSHEET_BYTES
      if (fileSize > maxBytes) {
        throw new Error(sourceType === 'image' ? '图片不能超过 5MB' : '课表文件不能超过 5MB')
      }

      this.setData({
        parsing: true,
        fileName,
        schedule: null,
        visibleCourses: [], facts: [], factReady: false, factLoading: false,
        factStageCode: '', associationOptions: [],
      })

      const fileID = await uploadAuthenticatedFile({ namespace: 'schedule-imports', filePath, fileName })
      if (generation !== this.importGeneration || owner !== (getSavedAuthResult()?.user.id || '')) return
      const result = await createScheduleImport({ fileID, fileName, sourceType, stageCode: selectedStage })
      if (generation !== this.importGeneration || owner !== (getSavedAuthResult()?.user.id || '')) return
      const schedule = result.schedule

      this.setData({
        importId: result.importId,
        schedule,
        termStartDate: schedule.termStartDate || '',
        viewMode: 'manage',
        stageChoice: selectedStage,
        stageChoiceLabel: TERM_OPTIONS.find(stage => stage.code === selectedStage)?.label || '',
      })
      this.refreshVisibleCourses()
      void this.loadFacts(selectedStage)

      if (result.fallbackReason) {
        wx.showModal({
          title: '已进入手动校正模式',
          content: schedule.warnings[0] || '自动解析未完成，你可以直接新增和编辑课程。',
          showCancel: false,
        })
      } else {
        wx.showToast({
          title: `识别到 ${schedule.courses.length} 门课程`,
          icon: 'success',
        })
      }
    } catch (error) {
      if (generation !== this.importGeneration || owner !== (getSavedAuthResult()?.user.id || '')) return
      wx.showModal({
        title: '课表导入失败',
        content: friendlyRequestError(error, '请检查文件格式、网络与课表布局后重试'),
        showCancel: false,
      })
    } finally {
      if (generation === this.importGeneration && owner === (getSavedAuthResult()?.user.id || '')) this.setData({ parsing: false })
    }
  },

  async persistSchedule(schedule: ParsedSchedule) {
    if (this.data.saving) return false
    if (!getSavedAuthResult()) {
      wx.showToast({ title: '登录后可保存课表', icon: 'none' })
      loginFor('pages/schedule-import/schedule-import', {}, true, null)
      return false
    }
    if (!this.data.importId) {
      if (schedule.sourceType !== 'manual' || !TERM_OPTIONS.some(stage => stage.code === schedule.stageCode)) {
        wx.showToast({ title: '请先选择课表归属学期', icon: 'none' })
        return false
      }
      try {
        this.setData({ saving: true, saveError: '' })
        const result = await createManualScheduleImport(schedule.stageCode!, schedule)
        this.setData({ importId: result.importId, schedule: result.schedule,
          fileName: '手动课表', termStartDate: result.schedule.termStartDate || '' })
        this.refreshVisibleCourses()
        return true
      } catch (error) {
        this.setData({ saveError: friendlyRequestError(error, '课表暂时未能保存，请重试') })
        return false
      } finally { this.setData({ saving: false }) }
    }
    if (!TERM_OPTIONS.some(stage => stage.code === schedule.stageCode)) {
      this.onReassignStage()
      wx.showToast({ title: '旧课表需先选定学期', icon: 'none' })
      return false
    }

    const owner = getSavedAuthResult()?.user.id || ''
    const importId = this.data.importId
    ++this.latestGeneration
    try {
      this.setData({ saving: true, saveError: '' })
      const persisted = await updateScheduleImport(importId, schedule)
      if (owner !== (getSavedAuthResult()?.user.id || '') || this.data.importId !== importId) return false
      this.setData({
        schedule: persisted,
        termStartDate: persisted.termStartDate || '',
        stageChoice: persisted.stageCode || '',
        stageChoiceLabel: TERM_OPTIONS.find(item => item.code === persisted.stageCode)?.label || '',
      })
      this.refreshVisibleCourses()
      if (persisted.stageCode && this.data.factStageCode !== persisted.stageCode) void this.loadFacts(persisted.stageCode)
      return true
    } catch (error) {
      if (owner !== (getSavedAuthResult()?.user.id || '') || this.data.importId !== importId) return false
      const message = friendlyRequestError(error, '课表暂时未能保存，请稍后再试')
      const code = error instanceof ApiRequestError
        ? error.code
        : 'request_failed'
      // Keep the imported courses visible. Never present an unsaved date as saved.
      this.setData({ saveError: message })
      console.warn('schedule_save_failed', { code })
      wx.showModal({
        title: '课表没有保存成功',
        content: message + '。识别出的课程仍在当前页面，未被清空。',
        showCancel: false,
      })
      return false
    } finally {
      if (owner === (getSavedAuthResult()?.user.id || '') && this.data.importId === importId) this.setData({ saving: false })
    }
  },

  async saveTermStartDate(date: string) {
    if (this.data.saving || !this.data.schedule) return
    if (!this.data.importId && this.data.schedule.sourceType === 'manual') {
      this.setData({ schedule: { ...this.data.schedule, termStartDate: date }, termStartDate: date })
      this.refreshVisibleCourses()
      wx.showToast({ title: '日期暂存在当前页面', icon: 'none' })
      return
    }
    if (!this.data.importId) return
    const id = this.data.importId
    const owner = getSavedAuthResult()?.user.id || ''
    ++this.latestGeneration
    try {
      this.setData({ saving: true, saveError: '' })
      // Metadata-only write: NEVER retry using the old full timetable PUT.
      // That legacy route rejects real parsed course data with
      // invalid_schedule_edit_payload and risks overwriting course edits.
      const confirmed = await updateScheduleFirstMonday(id, date)
      // An older pending response cannot rewrite a newly imported timetable.
      if (this.data.importId !== id || owner !== (getSavedAuthResult()?.user.id || '') || !this.data.schedule) return
      if (confirmed !== date) throw new Error('schedule_date_readback_mismatch')
      this.setData({
        schedule: { ...this.data.schedule, termStartDate: confirmed },
        termStartDate: confirmed,
      })
      this.refreshVisibleCourses()
    } catch (error) {
      if (this.data.importId !== id || owner !== (getSavedAuthResult()?.user.id || '')) return
      const missingRoute = error instanceof ApiRequestError &&
        error.code === 'backend_version_mismatch'
      const message = missingRoute
        ? '当前暂不能保存第一周日期。课表已保留，日期未变；请稍后重试或联系客服。'
        : friendlyRequestError(error, '本学期起始日期保存失败，请稍后再试')
      const code = error instanceof ApiRequestError
        ? error.code
        : 'request_failed'
      this.setData({ saveError: message })
      console.warn('schedule_date_save_failed', { code })
      wx.showModal({
        title: '第一周日期未保存',
        content: message + ' 课表课程仍然保留，原日期未被更改。',
        showCancel: false,
      })
    } finally {
      if (this.data.importId === id && owner === (getSavedAuthResult()?.user.id || '')) this.setData({ saving: false })
    }
  },

  setMondayMonth(date: Date) {
    const year = date.getUTCFullYear(), month = date.getUTCMonth()
    this.setData({
      mondayMonth: String(year) + '年' + String(month + 1) + '月',
      mondayOptions: mondayDatesInMonth(year, month),
    })
  },

  onOpenMondayPicker() {
    if (this.data.saving || !this.data.schedule) return
    const baseline = this.data.termStartDate
      ? new Date(this.data.termStartDate + 'T00:00:00Z')
      : new Date()
    // Use user's local calendar month when there is no saved date.
    const year = this.data.termStartDate ? baseline.getUTCFullYear() : baseline.getFullYear()
    const month = this.data.termStartDate ? baseline.getUTCMonth() : baseline.getMonth()
    this.setMondayMonth(new Date(Date.UTC(year, month, 1)))
    this.setData({ mondayPickerOpen: true })
  },
  onChangeMondayMonth(event: WechatMiniprogram.BaseEvent) {
    const delta = Number(event.currentTarget.dataset.delta)
    if (delta !== 1 && delta !== -1) return
    const now = this.data.mondayOptions[0]?.date
    if (!now) return
    const target = new Date(now + 'T00:00:00Z')
    this.setMondayMonth(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + delta, 1)))
  },
  onCloseMondayPicker() { this.setData({ mondayPickerOpen: false }) },
  onPickMonday(event: WechatMiniprogram.BaseEvent) {
    const date = String(event.currentTarget.dataset.date || '')
    if (!this.data.mondayOptions.some(option => option.date === date)) return
    this.setData({ mondayPickerOpen: false })
    this.onTermStartChange({ detail: { value: date } } as WechatMiniprogram.CustomEvent<{ value: string }>)
  },

  onTermStartChange(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (this.data.saving) return
    const termStartDate = event.detail.value
    const schedule = this.data.schedule
    if (!schedule) return
    if (!isMondayDate(termStartDate)) {
      wx.showModal({
        title: '请选择第一周的周一',
        content: '所选日期不是星期一。请对照学校教务日历，选择该学期第一周实际的周一；不会自动猜测或更改日期。',
        showCancel: false,
      })
      return
    }
    // Update one metadata field, not the entire recognized course array.
    void this.saveTermStartDate(termStartDate)
  },

  onAddCourse() {
    if (!this.data.schedule) {
      wx.showToast({ title: '请先导入课表，再手动补录', icon: 'none' })
      return
    }
    this.setData({
      editing: true,
      editingIndex: -1,
      courseDraft: emptyDraft(),
      factTouched: false,
      courseSaveError: '',
    })
    this.setEditorFact()
    // 未登录访客只在本地编辑，不读取成绩事实，保持“登录前不发起课表写入/读取”的约定。
    if (getSavedAuthResult() && this.data.schedule.stageCode && this.data.factStageCode !== this.data.schedule.stageCode) void this.loadFacts(this.data.schedule.stageCode)
  },

  onEditCourse(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index)
    const course = this.data.schedule?.courses[index]
    if (!course) return

    this.setData({
      editing: true,
      editingIndex: index,
      courseDraft: { ...course },
      factTouched: false,
      courseSaveError: '',
    })
    this.setEditorFact(course.courseKey)
    if (this.data.schedule?.stageCode && this.data.factStageCode !== this.data.schedule.stageCode) void this.loadFacts(this.data.schedule.stageCode)
  },

  onAssociateCourse(event: WechatMiniprogram.BaseEvent) {
    if (this.data.courseSaving || !this.data.factReady || this.data.factStageCode !== this.data.schedule?.stageCode) return
    const key = String(event.currentTarget.dataset.key || '')
    if (!this.data.associationOptions.some(option => option.key === key)) return
    this.setData({ 'courseDraft.courseKey': key, factTouched: false, courseSaveError: '' })
    this.setEditorFact(key)
  },

  onSeparateCourse() {
    if (this.data.courseSaving) return
    this.setData({ 'courseDraft.courseKey': undefined, factTouched: false, courseSaveError: '' })
    this.setEditorFact()
  },

  onDraftCredits(event: WechatMiniprogram.Input) {
    if (!this.data.factReady || this.data.courseSaving) return
    this.setData({ 'factDraft.credits': event.detail.value, factTouched: true })
  },

  onDraftGradeScale(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (!this.data.factReady || this.data.courseSaving) return
    const gradeIndex = Number(event.detail.value)
    const gradeScale = GRADE_OPTIONS[gradeIndex]?.value
    if (!gradeScale) return
    this.setData({ gradeIndex, 'factDraft.gradeScale': gradeScale, 'factDraft.gradeValue': '', factTouched: true })
  },

  onDraftGradeValue(event: WechatMiniprogram.Input) {
    if (!this.data.factReady || this.data.courseSaving) return
    this.setData({ 'factDraft.gradeValue': event.detail.value, factTouched: true })
  },

  onRetryFacts() {
    const stageCode = this.data.schedule?.stageCode
    if (stageCode && !this.data.factLoading) void this.loadFacts(stageCode)
  },

  onDraftName(event: WechatMiniprogram.Input) {
    if (this.data.courseSaving) return
    this.setData({ 'courseDraft.name': event.detail.value })
  },

  onDraftDay(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (this.data.courseSaving) return
    const dayIndex = Number(event.detail.value) + 1
    this.setData({
      'courseDraft.dayIndex': dayIndex,
      'courseDraft.day': DAY_OPTIONS[dayIndex - 1],
    })
  },

  onDraftSlot(event: WechatMiniprogram.Input) {
    if (this.data.courseSaving) return
    const slot = event.detail.value
    const sections = sectionRange(slot)
    this.setData({
      'courseDraft.slot': slot,
      'courseDraft.startSection': sections.start,
      'courseDraft.endSection': sections.end,
    })
  },

  onDraftLocation(event: WechatMiniprogram.Input) {
    if (this.data.courseSaving) return
    this.setData({ 'courseDraft.location': event.detail.value || null })
  },

  onDraftTeacher(event: WechatMiniprogram.Input) {
    if (this.data.courseSaving) return
    this.setData({ 'courseDraft.teacher': event.detail.value || null })
  },

  onDraftWeeks(event: WechatMiniprogram.Input) {
    if (this.data.courseSaving) return
    this.setData({ 'courseDraft.weeks': event.detail.value || null })
  },

  onCancelEdit() {
    if (this.data.courseSaving) return
    this.setData({
      editing: false,
      editingIndex: -1,
      courseDraft: emptyDraft(),
      factDraft: emptyFactDraft(),
      factTouched: false,
      courseSaveError: '',
    })
  },

  async onSaveCourse() {
    const schedule = this.data.schedule
    if (!schedule || this.data.courseSaving) return
    if (!getSavedAuthResult()) {
      wx.showToast({ title: '登录后可保存课程', icon: 'none' })
      loginFor('pages/schedule-import/schedule-import', {}, true, null)
      return
    }

    const draft = this.data.courseDraft
    if (!draft.name.trim() || !draft.slot.trim()) {
      wx.showToast({ title: '请填写课程名和节次', icon: 'none' })
      return
    }
    if (this.data.factTouched && (!this.data.factReady || this.data.factStageCode !== schedule.stageCode)) {
      this.setData({ courseSaveError: '尚未读取当前学期已确认成绩。请稍后重试，避免覆盖原有成绩。' })
      if (schedule.stageCode) void this.loadFacts(schedule.stageCode)
      return
    }
    const factError = this.data.factTouched ? factDraftError(this.data.factDraft) : null
    if (factError) {
      this.setData({ courseSaveError: factError })
      return
    }

    const normalized: ParsedScheduleCourse = {
      ...draft,
      name: draft.name.trim(),
      slot: draft.slot.trim(),
      location: draft.location?.trim() || null,
      teacher: draft.teacher?.trim() || null,
      weeks: draft.weeks?.trim() || null,
      raw: draft.raw || draft.name.trim(),
    }

    const owner = getSavedAuthResult()?.user.id || ''
    let importId = this.data.importId
    const factDraft = { ...this.data.factDraft }
    const factTouched = this.data.factTouched
    const savedIndex = this.data.editingIndex >= 0 ? this.data.editingIndex : schedule.courses.length
    const courses = [...schedule.courses]
    if (savedIndex < courses.length) {
      courses[savedIndex] = normalized
    } else {
      courses.push(normalized)
    }
    this.setData({ courseSaving: true, courseSaveError: '' })
    try {
      const result = await saveCourseSteps(
        () => this.persistSchedule({
          ...schedule,
          courses,
          warnings: schedule.warnings.filter((item) => !item.includes('手动')),
        }),
        () => this.data.schedule?.courses[savedIndex]?.courseKey,
        factTouched ? courseKey => {
          // The schedule and the fact are two requests. Never start the second
          // request after an account, import, or academic-term switch.
          if (!sameCourseContext({ owner, importId, stageCode: schedule.stageCode || '' }, {
            owner: getSavedAuthResult()?.user.id || '', importId: this.data.importId,
            stageCode: this.data.schedule?.stageCode || '',
          })) {
            throw new Error('course_editor_context_changed')
          }
          return saveMyCourseAcademicFact(courseKey, {
            stageCode: schedule.stageCode || '',
            credits: factDraft.credits.trim() === '' ? null : Number(factDraft.credits),
            gradeScale: factDraft.gradeScale,
            gradeValue: factDraft.gradeValue.trim() || null,
          })
        } : undefined,
      )
      if (!importId && result.status !== 'schedule-failed') importId = this.data.importId
      if (owner !== (getSavedAuthResult()?.user.id || '') || this.data.importId !== importId || result.status === 'schedule-failed') return
      if (result.status === 'key-missing') {
        this.setData({ courseSaveError: '课表已保存，但课程关联键未读回；成绩未提交，请稍后重试。' })
        return
      }
      const persistedCourse = this.data.schedule?.courses[savedIndex]
      if (persistedCourse) this.setData({ editingIndex: savedIndex, courseDraft: { ...persistedCourse } })
      if (result.status === 'fact-failed') {
        this.setData({ courseSaveError: '课表时段已保存，学分或成绩未确认：' + friendlyRequestError(result.error, '请检查成绩并重试。当前草稿已保留。') })
        return
      }
      const fact = result.fact
      if (fact) {
        if (fact.courseKey !== result.courseKey || fact.stageCode !== schedule.stageCode) {
          this.setData({ courseSaveError: '课表时段已保存，成绩保存结果未能核对；请重试确认。' })
          return
        }
        this.setData({ facts: [...this.data.facts.filter(item => item.courseKey !== fact.courseKey), fact], factTouched: false })
      }
      this.setData({ editing: false, editingIndex: -1, courseDraft: emptyDraft(), factDraft: emptyFactDraft(), courseSaveError: '' })
      wx.showToast({ title: '课程已保存', icon: 'success' })
    } finally {
      if (owner === (getSavedAuthResult()?.user.id || '') && this.data.importId === importId) {
        this.setData({ courseSaving: false })
      }
    }
  },

  onDeleteCourse(event: WechatMiniprogram.BaseEvent) {
    const index = Number(event.currentTarget.dataset.index)
    const schedule = this.data.schedule
    const course = schedule?.courses[index]
    if (!schedule || !course) return

    wx.showModal({
      title: '删除课程',
      content: !this.data.importId && schedule.sourceType === 'manual'
        ? `确定从当前临时课表删除“${course.name}”吗？`
        : `确定删除“${course.name}”吗？删除后将立即更新你的课表。`,
      confirmColor: '#c2413d',
      success: async (result) => {
        if (!result.confirm) return
        const courses = schedule.courses.filter((_, itemIndex) => itemIndex !== index)
        if (!this.data.importId && schedule.sourceType === 'manual') {
          this.setData({ schedule: { ...schedule, courses } })
          this.refreshVisibleCourses()
          return
        }
        const ok = await this.persistSchedule({ ...schedule, courses })
        if (ok) wx.showToast({ title: '课程已删除', icon: 'none' })
      },
    })
  },
})
