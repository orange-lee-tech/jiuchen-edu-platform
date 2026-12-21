// Navigation/session regressions using the real TS modules and a bounded wx double.
// Fixtures are synthetic. No network, production account, model or payment is used.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('../../apps/miniprogram/node_modules/typescript')
const root = path.resolve(__dirname, '../../apps/miniprogram/miniprogram')
const id = '00000000-0000-4000-8000-000000000001'
const secondId = '00000000-0000-4000-8000-000000000002'
const authFixture = (role = 'student', userId = id, token = 'test-session') => ({
  ok: true, user: { id: userId, role, displayName: '测试账号' }, businessIdentity: null,
  agreement: { type: 'user_terms', version: 'test', accepted: true },
  session: { token, expiresAt: '2099-01-01T00:00:00.000Z' },
})
const settle = () => new Promise((resolve) => setImmediate(resolve))

function harness() {
  const storage = new Map(), requests = [], navigations = [], tabs = [], modals = [], sheets = []
  const cache = new Map()
  const runtimeConfig = { apiTransport: 'http', apiBaseUrl: 'https://test.invalid' }
  let pages = [], pageDefinition, componentDefinition, appDefinition
  const wx = {
    getStorageSync: (key) => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: (key) => storage.delete(key),
    getStorage:o=>storage.has(o.key)?o.success({data:storage.get(o.key)}):o.fail?.(),
    setStorage:o=>{storage.set(o.key,o.data);o.complete?.()},
    removeStorage:o=>{storage.delete(o.key);o.complete?.()},
    request: (options) => requests.push(options),
    setTabBarItem: (options) => tabs.push(options), setNavigationBarTitle() {}, showToast() {},
    showModal(options) { modals.push(options) }, showActionSheet(options) { sheets.push(options) }, setClipboardData() {},
    switchTab: (options) => navigations.push({ api: 'switchTab', ...options }),
    navigateTo: (options) => navigations.push({ api: 'navigateTo', ...options }),
    redirectTo: (options) => navigations.push({ api: 'redirectTo', ...options }),
    reLaunch: (options) => navigations.push({ api: 'reLaunch', ...options }),
    navigateBack: (options) => navigations.push({ api: 'navigateBack', ...options }),
  }
  function load(relative) {
    const filename = path.resolve(root, relative.endsWith('.ts') ? relative : relative + '.ts')
    if (cache.has(filename)) return cache.get(filename).exports
    const module = { exports: {} }; cache.set(filename, module)
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
    const requireLocal = (target) => target.includes('config/runtime') ? { runtimeConfig } : load(path.relative(root, path.resolve(path.dirname(filename), target)))
    vm.runInNewContext(source, { module, exports: module.exports, require: requireLocal, wx, getCurrentPages: () => pages, App: (definition) => { appDefinition = definition }, Page: (definition) => { pageDefinition = definition }, Component: (definition) => { componentDefinition = definition }, console, setTimeout, clearTimeout, Date, Promise, Set, Map, WeakMap }, { filename })
    return module.exports
  }
  function instantiate(definition, extras = {}) {
    const instance = { ...definition, ...definition.methods, ...extras, data: JSON.parse(JSON.stringify(definition.data)), setData(value) { Object.assign(this.data, value) }, triggerEvent() {} }
    return instance
  }
  return { wx, storage, requests, navigations, tabs, modals, sheets, load, runtimeConfig,
    auth: load('utils/auth'), nav: load('utils/navigation'),
    setPages(value) { pages = value },
    page(route, options = {}) { load(route); const page = instantiate(pageDefinition, { route, options }); pages = [page]; return page },
    component(name, props = {}) { load('components/' + name + '/' + name); return instantiate(componentDefinition, { properties: props }) },
    app() { load('app'); return appDefinition },
    respond(index, data, statusCode = 200) { requests[index].success({ statusCode, data }) },
  }
}

test('four native paths; legacy pages and new scoped operations pages remain registered', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'))
  assert.equal(config.pages.length, 24)
  for(const route of ['pages/staff-profile/staff-profile','pages/admin-credits/admin-credits','pages/teacher-news-tags/teacher-news-tags'])assert.ok(config.pages.includes(route))
  assert.deepEqual(config.tabBar.list.map((item) => item.pagePath), ['pages/index/index', 'pages/classroom/classroom', 'pages/news/news', 'pages/profile/profile'])
  assert.ok(config.pages.includes('pages/position/position'))
  const h = harness()
  for (const slot of ['home', 'plan', 'opportunity', 'mine']) h.nav.openSlot(slot)
  assert.ok(h.navigations.every((item) => item.api === 'switchTab' && !item.url.includes('?') && !item.url.includes('/position/')))
})

function virtualPaymentPage() {
  const h = harness()
  h.auth.saveAuthResult(authFixture())
  const p = h.page('pages/assessment-form/assessment-form')
  const wallet = h.component('credit-wallet', { mode: 'compact', accountId: id })
  // The production page renders this component; exercise its real payment
  // state machine without invoking attached()'s unrelated credit refresh.
  wallet.data.activeOwner = id
  wallet.data.billingEnabled = true
  wallet.data.checkoutEnabled = true
  wallet.loadCredits = async () => {}
  h.wx.login = ({ success }) => success({ code: 'synthetic-wechat-code' })
  return { h, p, wallet }
}

test('guest manual timetable stays local through login and saves only on a second tap', async () => {
  const h = harness()
  const page = h.page('pages/schedule-import/schedule-import')
  page.onLoad({})
  assert.equal(page.data.guestEditing, true)
  page.onStartManualSchedule()
  page.onSelectStage({ currentTarget: { dataset: { code: 'junior-fall' } } })
  page.onConfirmStage()
  assert.equal(page.data.schedule.sourceType, 'manual')
  page.setData({ editing: true, courseDraft: { ...page.data.courseDraft, name: '合成课程', slot: '第1-2节' } })
  await page.onSaveCourse()
  assert.equal(h.requests.length, 0, 'guest never uploads or writes a timetable')
  assert.equal(h.navigations.at(-1)?.url, '/pages/login/login')
  assert.equal(page.data.courseDraft.name, '合成课程')

  h.auth.saveAuthResult(authFixture('user'))
  page.onShow()
  assert.equal(page.data.courseDraft.name, '合成课程')
  assert.equal(h.requests.length, 0, 'login return does not submit')
  const pending = page.onSaveCourse()
  await settle()
  assert.equal(h.requests.length, 1)
  assert.match(h.requests[0].url, /\/me\/classroom\/schedule-imports\/manual$/)
  assert.equal(h.requests[0].data.schedule.courses[0].name, '合成课程')
  h.respond(0, { ok: true, importId: secondId, schedule: {
    ...h.requests[0].data.schedule, courses: [{ ...h.requests[0].data.schedule.courses[0], courseKey: id }],
  } })
  await pending
  assert.equal(page.data.importId, secondId)
  assert.equal(page.data.editing, false)
})

test('guest assessment keeps typed fields across login without creating a draft', async () => {
  const h = harness()
  const page = h.page('pages/assessment-form/assessment-form')
  page.onLoad({})
  page.data.profile.university = '登录前填写的学校'
  page.setData({ researchDirection: '研究方向' })
  await page.onRunAssessment()
  assert.equal(h.requests.length, 0)
  assert.equal(h.navigations.at(-1)?.url, '/pages/login/login')
  h.auth.saveAuthResult(authFixture('user'))
  page.onShow()
  await settle()
  assert.equal(h.requests.length, 2)
  h.respond(0, { ok: true, profile: { university: null, major: null, currentGrade: null,
    gpaText: null, rankText: null, enrollmentYear: null } })
  h.respond(1, { ok: true, providerConfigured: true, materialImport: { enabled: false } })
  await settle()
  assert.equal(page.data.profile.university, '登录前填写的学校')
  assert.equal(page.data.researchDirection, '研究方向')
  assert.equal(page.data.guestEditing, false)
  assert.equal(h.requests.filter(request => /\/me\/assessments$/.test(request.url)).length, 0)
})

test('guest planning shows editable cards and saves nothing before login', async () => {
  const h = harness()
  const page = h.page('pages/classroom/classroom')
  await page.initializeClassroom()
  assert.equal(page.data.mode, 'guest')
  assert.ok(page.data.plans.some(plan => plan.type === 'gpa'))
  assert.equal(page.data.showGuidance, false)
  page.onPlanTap({ currentTarget: { dataset: { type: 'gpa' } } })
  page.onInlineTitleInput({ detail: { value: '登录前的成绩规划' } })
  await page.onSaveInlinePlan()
  assert.equal(h.requests.length, 0)
  assert.equal(page.data.inlinePlanDraft.title, '登录前的成绩规划')
  assert.equal(h.navigations.at(-1)?.url, '/pages/login/login')
})

test('switching grouped plan sources asks before discarding an edited draft', () => {
  const h = harness()
  const page = h.page('pages/classroom/classroom')
  page.selectedOwner = 'account-1'
  page.data.currentStageCode = 'senior-fall'
  page.data.plans = [{ id: 'personal-plan', type: 'internship', title: '个人标题', items: [],
    revisionStatus: 'approved', progress: '', sources: [
      { id: 'personal-plan', source: 'personal', title: '个人标题', items: [] },
      { id: 'formal-plan', source: 'formal', title: '正式标题', items: [] },
    ] }]
  page.onPlanSourceTap({ currentTarget: { dataset: { type: 'internship', id: 'personal-plan' } } })
  page.onInlineTitleInput({ detail: { value: '未保存的新标题' } })
  page.onPlanSourceTap({ currentTarget: { dataset: { type: 'internship', id: 'formal-plan' } } })
  assert.equal(page.data.inlinePlanDraft.title, '未保存的新标题')
  assert.equal(h.modals.at(-1).title, '放弃未保存修改？')
  h.modals.at(-1).success({ confirm: false })
  assert.equal(page.data.inlinePlanDraft.title, '未保存的新标题')
  h.modals.at(-1).success({ confirm: true })
  assert.equal(page.data.inlinePlanDraft.sourcePlanId, 'formal-plan')
  assert.equal(page.data.inlinePlanDraft.title, '正式标题')
})

const syntheticVirtualOrder = {
  ok: true,
  order: { id: secondId, status: 'pending', amountFen: 10, creditAmount: 2 },
  payment: { mode: 'short_series_goods', signData: 'fixture', paySig: 'fixture', signature: 'fixture' },
}

test('virtual payment distinguishes order creation failure before invoking WeChat', async () => {
  const { h, wallet: p } = virtualPaymentPage()
  let invoked = 0
  h.wx.requestVirtualPayment = () => { invoked++ }
  const purchase = p.beginCreditPurchase('JC000')
  await settle()
  h.respond(0, { error: 'wechat_virtual_payment_not_ready' }, 503)
  await purchase
  assert.equal(invoked, 0)
  assert.equal(p.data.pendingPaymentOrderId, '')
  assert.equal(h.modals.at(-1).title, '创建订单失败')
})

test('saving an incomplete assessment draft retains partial targets without starting payment or AI',async()=>{
  const {h,p}=virtualPaymentPage()
  p.data.targets=[{schoolName:'',programName:'部分填写',researchDirection:'',note:''}]
  const save=p.onSaveDraft();await settle()
  assert.equal(h.requests.length,1);assert.match(h.requests[0].url,/\/me\/assessments$/)
  assert.equal(h.requests[0].data.input.targets[0].programName,'部分填写')
  h.respond(0,{ok:true,assessment:{id:secondId,status:'draft',input:h.requests[0].data.input}});await save
  assert.equal(p.data.draftId,secondId);assert.equal(h.requests.length,1)
  p.data.profile={university:'某校',major:'物理',currentGrade:'大三',gpaText:'',rankText:'',backgroundNote:''}
  p.data.targets=[{schoolName:'目标院校',programName:'',researchDirection:'',note:''},{schoolName:'',programName:'未完成',researchDirection:'',note:''}]
  assert.throws(()=>p.buildInput(),/未完成的目标院校/,'formal submission must not discard partial target rows')
  assert.equal(p.buildDraftInput().targets.length,2)
})

test('new employee and operation routes enforce their role scopes',()=>{
  const h=harness()
  for(const role of ['student','teacher','admin','staff']){
    assert.equal(h.nav.routeAllowed('pages/staff-profile/staff-profile',role),['teacher','admin'].includes(role))
    assert.equal(h.nav.routeAllowed('pages/admin-credits/admin-credits',role),role==='admin')
    assert.equal(h.nav.routeAllowed('pages/teacher-news-tags/teacher-news-tags',role),role==='teacher')
  }
  assert.equal(h.nav.validateIntent('pages/plan-editor/plan-editor',{stage:'senior-fall',type:'custom'}).params.type,'custom')
})

test('entirely blank assessment form saves a draft without running a model or purchasing credits',async()=>{
  const {h,p}=virtualPaymentPage()
  p.data.profile={university:'',major:'',currentGrade:'',gpaText:'',rankText:'',backgroundNote:''}
  p.data.targets=[{schoolName:'',programName:'',researchDirection:'',note:''}]
  const saved=p.onSaveDraft();await settle()
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].method,'POST')
  assert.match(h.requests[0].url,/\/me\/assessments$/)
  assert.equal(h.requests[0].data.input.profile.university,'')
  h.respond(0,{ok:true,assessment:{id:secondId,status:'draft'}});await saved
  assert.equal(p.data.draftId,secondId);assert.equal(h.requests.length,1)
  assert.throws(()=>p.buildInput())
})

test('staff profile never displays a late phone response after leaving the page',async()=>{
  const h=harness();h.auth.saveAuthResult(authFixture('teacher'))
  const p=h.page('pages/staff-profile/staff-profile'),load=p.load()
  h.respond(0,{ok:true,user:authFixture('teacher').user,businessIdentity:null});await settle()
  assert.match(h.requests[1].url,/\/me\/staff-profile$/)
  p.onHide()
  h.respond(1,{ok:true,profile:{realName:'合成老师',phone:'13800000000',department:'合成部门',supervisor:'合成主管'}})
  await load
  assert.equal(p.data.phone,'');assert.equal(p.data.realName,'');assert.equal(p.data.role,'')
})

test('admin credit pending operation survives departure, never stores PIN and rereads available credits',async()=>{
  const h=harness();h.auth.saveAuthResult(authFixture('admin'))
  const p=h.page('pages/admin-credits/admin-credits'),student={id:secondId,userId:secondId,name:'合成学员',university:null}
  p.owner=id;p.setData({allowed:true,students:[student],selected:0,amount:'5',reason:'合成补偿',pin:'123456'})
  const first=p.submit();await settle()
  const key=h.requests[0].data.idempotencyKey
  assert.equal(h.storage.get('jiuchen-admin-credit-pending:'+id).key,key)
  assert.equal(h.storage.get('jiuchen-admin-credit-pending:'+id).pin,undefined)
  p.onHide();assert.equal(p.data.busy,false);assert.equal(p.data.pin,'')
  h.respond(0,{ledgerEntryId:'ledger-1',before:0,after:5,amount:5,reason:'合成补偿',actorId:id});await first
  assert.equal(p.data.receipt,null)
  const reload=p.load()
  h.respond(1,{ok:true,user:authFixture('admin').user,businessIdentity:null});await settle()
  h.respond(2,{ok:true,students:[student]});await reload
  assert.equal(p.data.key,key);assert.equal(p.data.attempted,true)
  p.data.pin='123456'
  const retry=p.submit();await settle();assert.equal(h.requests[3].data.idempotencyKey,key)
  h.respond(3,{ledgerEntryId:'ledger-1',before:0,after:5,amount:5,reason:'合成补偿',actorId:id,idempotent:true});await settle()
  assert.match(h.requests[4].url,/\/me\/admin\/credit-adjustments\//)
  h.respond(4,{balance:3,settledBalance:5,heldBalance:2});await retry
  assert.equal(p.data.receipt.after,5);assert.equal(p.data.balance,3);assert.equal(p.data.busy,false)
})

test('cancelled or failed virtual payment retains the pending order and exposes only safe platform details', async () => {
  for (const failure of [
    { errCode: -2, errMsg: 'requestVirtualPayment:fail cancel' },
    { errCode: -15010, errMsg: 'requestVirtualPayment:fail 商品未发布' },
    { errCode: -15013, errMsg: 'requestVirtualPayment:fail goodsPrice错误' },
    { errCode: -15006, errMsg: 'requestVirtualPayment:fail paySig=private-value' },
  ]) {
    const { h, wallet: p } = virtualPaymentPage()
    h.wx.requestVirtualPayment = ({ fail }) => fail(failure)
    const purchase = p.beginCreditPurchase('JC000')
    await settle()
    h.respond(0, syntheticVirtualOrder)
    await purchase
    assert.equal(p.data.pendingPaymentOrderId, secondId)
    assert.match(h.modals.at(-1).content, new RegExp(String(failure.errCode)))
    if(failure.errCode===-15013) {
      assert.equal(p.data.canEndPendingOrder,true)
      assert.match(h.modals.at(-1).content,/微信道具价格与当前购买金额不一致/)
    }
    assert.doesNotMatch(h.modals.at(-1).content, /private-value|paySig/)
    assert.equal(h.requests.length, 1, 'a failed client callback never settles credits')
    p.setData({ pendingPaymentOrderId: '' })
    p.restorePending()
    assert.equal(p.data.pendingPaymentOrderId, secondId, 'an app revisit restores the unresolved order')
    await p.beginCreditPurchase('JC000')
    assert.equal(h.requests.length, 1, 'unverified order blocks a second charge')
    assert.equal(h.modals.at(-1).title, '请先核实上一笔订单')
  }
})

test('a confirmed pre-checkout rejection can end only the owned unresolved order and unlock all goods', async () => {
  const {h,wallet:p}=virtualPaymentPage()
  h.wx.requestVirtualPayment=({fail})=>fail({errCode:-15013,errMsg:'requestVirtualPayment:fail goodsPrice错误'})
  const first=p.beginCreditPurchase('JC000')
  await settle()
  h.respond(0,syntheticVirtualOrder)
  await first
  assert.equal(p.data.canEndPendingOrder,true)
  const before=p.endUnpaidPayment()
  await settle()
  assert.match(h.requests[1].url,/\/virtual-payment-orders\/.*\/end-unpaid$/)
  assert.equal(h.requests[1].data.prePaymentErrorCode,undefined,'client error code is diagnostic only')
  assert.equal(h.requests[1].data.confirmUnpaid,true)
  h.respond(1,{ok:false,error:'virtual_order_checkout_window_open'},409)
  await before
  assert.equal(p.data.pendingPaymentOrderId,secondId,'the open checkout window keeps the order locked')
  const retry=p.endUnpaidPayment()
  await settle()
  h.respond(2,{ok:true,state:'closed',credited:false})
  await retry
  assert.equal(p.data.pendingPaymentOrderId,'')
  assert.equal(p.data.canEndPendingOrder,false)
  assert.equal(h.storage.has('jiuchen:virtual-order:'+id),false)
  assert.equal(h.storage.has('jiuchen:virtual-order-failure:'+id),false)
  const next=p.beginCreditPurchase('JC003')
  await settle()
  assert.equal(h.requests.length,4,'a different SKU can create a new order only after trusted closure')
  h.respond(3,{error:'wechat_virtual_payment_not_ready'},503)
  await next
})

test('WeChat callback success with failed official query remains unresolved until a trusted terminal response', async () => {
  const { h, wallet: p } = virtualPaymentPage()
  h.wx.requestVirtualPayment = ({ success }) => success()
  const purchase = p.beginCreditPurchase('JC000')
  await settle()
  h.respond(0, syntheticVirtualOrder)
  await settle()
  assert.match(h.requests[1].url, /\/virtual-payment-orders\/.*\/reconcile$/)
  h.respond(1, { error: 'virtual_payment_query_unavailable' }, 503)
  await purchase
  assert.equal(h.modals.at(-1).title, '官方查单未完成')
  assert.equal(p.data.pendingPaymentOrderId, secondId)
  await p.beginCreditPurchase('JC000')
  assert.equal(h.requests.length, 2, 'unknown state cannot open a new order')

  p.onVerifyCreditPayment()
  p.onVerifyCreditPayment()
  assert.equal(h.requests.length, 3, 'only one manual query runs at a time')
  h.respond(2, { ok: true, state: 'closed', credited: false })
  await settle()
  assert.equal(p.data.pendingPaymentOrderId, '')
  assert.equal(p.data.verifyingPayment, false)
  assert.equal(h.storage.has('jiuchen:virtual-order:' + id), false, 'only the resolved local order marker is removed')
  assert.equal(h.modals.at(-1).title, '购买订单已结束')
  assert.doesNotMatch(h.modals.at(-1).content, /微信确认订单已关闭/, 'manual local closure is not called an official WeChat closure')
  const retry = p.beginCreditPurchase('JC000')
  await settle()
  assert.equal(h.requests.length, 4, 'trusted closed state unlocks creation of a fresh order')
  h.respond(3, { error: 'wechat_virtual_payment_not_ready' }, 503)
  await retry
  assert.equal(p.data.pendingPaymentOrderId, '')
})

test('shared week and today/tomorrow filters cover China dates, odd/even weeks and sorted sections', () => {
  const { weeklyScheduleView, dailyScheduleView, weekMatches, currentWeekFromStart } = harness().load('utils/schedule-view')
  assert.equal(currentWeekFromStart('2026-09-07', new Date('2026-09-13T15:59:59Z')), 1)
  assert.equal(currentWeekFromStart('2026-09-07', new Date('2026-09-13T16:00:00Z')), 2)
  assert.equal(currentWeekFromStart('2026-09-07', new Date('2026-09-01')), 0)
  assert.equal(weekMatches('1-4,6,8-10周(单)', 9), true)
  assert.equal(weekMatches('1-4,6,8-10周(单)', 8), false)
  assert.equal(weekMatches('1-4,6,8-10周', 7), false)
  assert.equal(weekMatches('2至8周(双)', 4), true)
  const today = new Date('2026-09-14T04:00:00Z')
  assert.equal(weeklyScheduleView(null, today).state, 'missing')
  assert.equal(weeklyScheduleView({ courses: [] }, today).state, 'date')
  assert.equal(weeklyScheduleView({ termStartDate: '2026-09-07', courses: [] }, today).state, 'empty')
  const view = weeklyScheduleView({ termStartDate: '2026-09-07', courses: [{ name: 'later', dayIndex: 2, startSection: 1, weeks: null }, { name: 'last', dayIndex: 1, startSection: 5, weeks: '1-8' }, { name: 'first', dayIndex: 1, startSection: 1, weeks: '双' }] }, today)
  assert.equal(view.state, 'ready'); assert.equal(view.visibleCourses.map(c => c.name).join(','), 'first,last,later')
  const schedule = { termStartDate:'2026-09-07', courses:[
    {name:'Monday late',dayIndex:1,startSection:5,weeks:'1-8'},
    {name:'Monday early',dayIndex:1,startSection:1,weeks:'单'},
    {name:'Tuesday',dayIndex:2,startSection:1,weeks:'双'},
  ] }
  const sunday = new Date('2026-09-06T15:59:00Z') // Sunday 23:59 in China
  assert.equal(dailyScheduleView(schedule, 0, sunday).state, 'before')
  assert.deepEqual(Array.from(dailyScheduleView(schedule, 1, sunday).courses, c => c.name), ['Monday early','Monday late'])
  const monday = new Date('2026-09-13T16:00:00Z') // Next Monday 00:00 in China
  assert.equal(dailyScheduleView(schedule, 0, monday).week, 2)
  assert.deepEqual(Array.from(dailyScheduleView(schedule, 0, monday).courses, c => c.name), ['Monday late'])
  assert.deepEqual(Array.from(dailyScheduleView(schedule, 1, monday).courses, c => c.name), ['Tuesday'])
  assert.equal(dailyScheduleView(null, 0, monday).state, 'missing')
  assert.equal(dailyScheduleView({ courses: [] }, 0, monday).state, 'date')
  assert.equal(dailyScheduleView({ termStartDate:'2026-09-07',courses:[] }, 0, monday).state, 'empty')
})

test('today workbench shows the saved classroom plan state', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const page = h.page('pages/index/index'); page.onShow()
  h.respond(0, { ok:true, user:authFixture('student').user, businessIdentity:null }); await settle()
  h.respond(h.requests.findIndex(item => item.url.endsWith('/me/classroom/stage-suggestion')), {ok:true,currentStage:'junior-fall',suggestedStage:'junior-fall',mode:'manual'}); await settle()
  const classroom = h.requests.findIndex(item => item.url.includes('/me/classroom?stage=junior-fall'))
  const profile = h.requests.findIndex(item => item.url.endsWith('/me/profile'))
  assert.ok(classroom >= 0 && profile >= 0)
  assert.equal(h.requests.some(item => item.url.includes('/schedule-imports/latest')), false,
    'schedule query waits for the actual classroom stage')
  h.respond(classroom, {ok:true, student:{currentStage:'junior-fall'}, stage:{code:'junior-fall'},
    plans:[{type:'gpa',title:'课程成绩计划',id:'saved-plan',revisionStatus:'approved',items:[]}], mentors:[],records:[]})
  await settle()
  const schedule = h.requests.findIndex(item => item.url.includes('/schedule-imports/latest'))
  assert.ok(schedule >= 0)
  assert.match(h.requests[schedule].url, /stageCode=junior-fall/)
  h.respond(schedule, {ok:true,import:null})
  h.respond(profile, {ok:true,profile:{university:'测试大学',major:'测试专业',currentGrade:'大三'}})
  await settle()
  assert.equal(page.data.planStageLabel,'大三上')
  assert.equal(page.data.planPreview[0].status,'已保存')
  assert.equal(page.data.scheduleState,'missing')
  page.onHide()
  assert.equal(page.data.planPreview.length,0,'private preview is cleared when the tab hides')
})

test('today workbench never displays a schedule from another semester or a holiday', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const page = h.page('pages/index/index'); page.onShow()
  h.respond(0, { ok:true, user:authFixture('student').user, businessIdentity:null }); await settle()
  h.respond(h.requests.findIndex(item => item.url.endsWith('/me/classroom/stage-suggestion')), {ok:true,currentStage:'junior-winter',suggestedStage:'junior-winter',mode:'manual'}); await settle()
  const classroom = h.requests.findIndex(item => item.url.includes('/me/classroom?stage=junior-winter'))
  const profile = h.requests.findIndex(item => item.url.endsWith('/me/profile'))
  h.respond(classroom, {ok:true, student:{currentStage:'junior-winter'}, stage:{code:'junior-winter'},
    plans:[], mentors:[],records:[]})
  h.respond(profile, {ok:true,profile:{university:'测试大学',major:'测试专业',currentGrade:'大三'}})
  await settle()
  assert.equal(page.data.scheduleState, 'holiday')
  assert.equal(h.requests.some(item => item.url.includes('/schedule-imports/latest')), false)
  page.onScheduleDay({currentTarget:{dataset:{day:1}}})
  assert.equal(page.data.scheduleState, 'holiday')
  page.onHide()

  const other = harness(); other.auth.saveAuthResult(authFixture('student'))
  const termPage = other.page('pages/index/index'); termPage.onShow()
  other.respond(0, { ok:true, user:authFixture('student').user, businessIdentity:null }); await settle()
  other.respond(other.requests.findIndex(item => item.url.endsWith('/me/classroom/stage-suggestion')), {ok:true,currentStage:'junior-fall',suggestedStage:'junior-fall',mode:'manual'}); await settle()
  const termClassroom = other.requests.findIndex(item => item.url.includes('/me/classroom?stage=junior-fall'))
  other.respond(termClassroom, {ok:true, student:{currentStage:'junior-fall'}, stage:{code:'junior-fall'},
    plans:[], mentors:[], records:[]})
  await settle()
  const schedule = other.requests.findIndex(item => item.url.includes('/schedule-imports/latest'))
  assert.ok(schedule >= 0)
  other.respond(schedule, {ok:true, import:{schedule:{stageCode:'sophomore-spring',
    termStartDate:'2026-09-07',courses:[{name:'不得展示的课程',dayIndex:1,startSection:1}]}}})
  await settle()
  assert.equal(termPage.data.scheduleCourses.length, 0)
  assert.match(termPage.data.scheduleError, /阶段与档案不一致/)
  termPage.onHide()
})

test('plan save requires a direct-save response and rejects an old pending-review API', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const api = h.load('utils/request')
  const payload = { title: '英语规划', items: [{ name: '练习', status: 'pending' }] }
  const stale = api.saveMyClassroomPlan('junior-fall', 'english', payload)
  h.respond(0, { ok: true, revision: { id: 'old-revision', status: 'pending' } })
  await assert.rejects(stale, /plan_direct_save_unavailable/)
  const saved = api.saveMyClassroomPlan('junior-fall', 'english', payload)
  h.respond(1, { ok: true, plan: { id: 'saved-plan', status: 'saved' } })
  assert.equal((await saved).id, 'saved-plan')
})

test('weekly card expands independently of plans and failures are retryable', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture())
  const p = h.page('pages/classroom/classroom')
  p.setData({ actualStageCode: 'junior-fall', stageScheduleSafe: true })
  p.onCurrentWeekSchedule()
  assert.equal(p.data.weekExpanded, true); assert.equal(h.navigations.length, 0)
  p.loadCurrentWeek()
  assert.match(h.requests[0].url, /stageCode=junior-fall/)
  h.respond(0, { error: 'failure' }, 500); await settle()
  assert.ok(p.data.weekError); assert.equal(p.data.weekLoading, false)
  p.loadCurrentWeek(); h.respond(1, { ok: true, import: null }); await settle()
  assert.equal(p.data.weekState, 'missing'); assert.equal(p.data.weekError, '')
  p.onStageChange({ currentTarget: { dataset: { index: 1 } } })
  assert.equal(p.data.weekExpanded, true); assert.equal(p.data.currentStageCode, 'freshman-winter')
  assert.equal(h.navigations.length, 0)
  h.respond(2, { error: 'failure' }, 500); await settle()
})

test('weekly card groups all seven days by teaching week without changing plans', () => {
  const p = harness().page('pages/classroom/classroom')
  const course = (name, weeks) => ({ name, dayIndex: 1, startSection: 1, endSection: 2, weeks, location: null, teacher: null })
  p.weekSchedule = { courses: [course('单周课', '单周'), course('双周课', '双周')], termStartDate: '2026-09-07', stageCode: 'junior-fall' }
  p.setData({ stageScheduleSafe: true, currentTeachingWeek: 3, plans: [{ type: 'gpa' }] })
  assert.equal(p.data.weekOptions.length, 20)
  p.updateWeekSelection(2)
  assert.equal(p.data.weekDays.length, 7)
  assert.deepEqual(Array.from(p.data.weekDays[0].courses, item => item.name), ['双周课'])
  assert.equal(p.data.weekDays[1].courses.length, 0)
  p.updateWeekSelection(3)
  assert.deepEqual(Array.from(p.data.weekDays[0].courses, item => item.name), ['单周课'])
  p.weekSchedule = { ...p.weekSchedule, courses: [] }
  p.updateWeekSelection(4)
  assert.equal(p.data.weekState, 'empty')
  assert.equal(p.data.plans.length, 1)
})

test('public shares carry fixed routes and assessment history keeps its existing switch', () => {
  const today = fs.readFileSync(path.join(root, 'pages/index/index.ts'), 'utf8')
  const brand = fs.readFileSync(path.join(root, 'pages/brand/brand.ts'), 'utf8')
  const assessment = fs.readFileSync(path.join(root, 'pages/assessment-form/assessment-form.wxml'), 'utf8')
  for (const [source, route] of [[today, '/pages/index/index'], [brand, '/pages/brand/brand']]) {
    assert.match(source, /enableNativeShare\('/)
    assert.match(source, /onShareAppMessage\(\)/)
    assert.match(source, /onShareTimeline\(\)/)
    assert.ok(source.includes(`path: '${route}'`))
    assert.doesNotMatch(source, /query: ''/)
    assert.ok(fs.existsSync(path.join(root, route.slice(1) + '.wxml')))
    assert.ok(fs.existsSync(path.join(root, 'assets/jiuchen-visual-v1/banners/today-campus-hero.png')))
  }
  assert.match(assessment, /bindtap="onViewHistory"/)
  assert.match(assessment, /class="context-history-link" bindtap="onViewHistory"/)
  assert.match(assessment, /checked="\{\{includeRecentAssessments\}\}"[^>]*bindchange="onIncludeHistory"/)
})

test('plan editor imports courses only from the selected semester and blocks saves after a failed read', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const page = h.page('pages/plan-editor/plan-editor')
  page.onLoad({stage:'junior-fall',type:'gpa'})
  h.respond(0, {ok:true,user:authFixture('student').user,businessIdentity:null}); await settle()
  const classroom = h.requests.findIndex(item => item.url.includes('/me/classroom?stage=junior-fall'))
  assert.ok(classroom >= 0)
  h.respond(classroom, {ok:true,student:{name:'测试学员'},stage:{code:'junior-fall'},
    plans:[{type:'gpa',title:'课程成绩计划',id:null,revisionStatus:'none',items:[]}],mentors:[],records:[]})
  await settle()
  const schedule = h.requests.findIndex(item => item.url.includes('/schedule-imports/latest'))
  assert.ok(schedule >= 0)
  assert.match(h.requests[schedule].url,/stageCode=junior-fall/)
  h.respond(schedule,{ok:true,import:null}); await settle()
  const versions = h.requests.findIndex(item => item.url.includes('/versions'))
  if (versions >= 0) { h.respond(versions,{ok:true,revisions:[]}); await settle() }
  assert.equal(page.data.loadError,'')

  const failed = harness(); failed.auth.saveAuthResult(authFixture('student'))
  const editor = failed.page('pages/plan-editor/plan-editor')
  editor.onLoad({stage:'junior-fall',type:'gpa'})
  failed.respond(0,{ok:true,user:authFixture('student').user,businessIdentity:null}); await settle()
  const failedRead = failed.requests.findIndex(item => item.url.includes('/me/classroom?stage=junior-fall'))
  failed.respond(failedRead,{ok:false,error:'network_unavailable'},503); await settle()
  assert.ok(editor.data.loadError)
  const beforeSave = failed.requests.length
  await editor.onSave()
  assert.equal(failed.requests.length,beforeSave,'failed read must not submit a stale plan')
})

test('today task deep link loads and saves the exact formal plan source', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const formalPlanId = '00000000-0000-4000-8000-000000000003'
  const personalPlanId = '00000000-0000-4000-8000-000000000004'
  const formalTaskId = '00000000-0000-4000-8000-000000000005'
  const personalTaskId = '00000000-0000-4000-8000-000000000006'
  const home = h.page('pages/index/index')
  home.currentHomeStudentId = id
  home.setData({ shellPhase: 'ready', upcomingTasks: [
    { id: formalTaskId, planId: formalPlanId, stageCode: 'senior-fall', type: 'internship' },
  ] })
  home.onUpcomingTask({ currentTarget: { dataset: { id: formalTaskId } } })
  assert.ok(h.navigations.at(-1).url.includes(`planId=${formalPlanId}`))

  const page = h.page('pages/plan-editor/plan-editor')
  page.onLoad({ stage: 'senior-fall', type: 'internship', planId: formalPlanId, taskId: formalTaskId })
  h.respond(0, { ok: true, user: authFixture('student').user, businessIdentity: null })
  await settle()
  const classroom = h.requests.findIndex(item => item.url.includes('/me/classroom?stage=senior-fall'))
  assert.ok(classroom >= 0)
  h.respond(classroom, { ok: true, student: { name: '测试学员' }, stage: { code: 'senior-fall' },
    plans: [{
      id: personalPlanId, type: 'internship', title: '个人实习规划', revisionStatus: 'approved',
      items: [{ id: personalTaskId, sortOrder: 0, name: '个人任务', target: null, dueDate: '2026-12-01', status: 'pending' }],
      sources: [
        { id: personalPlanId, source: 'personal', title: '个人实习规划',
          items: [{ id: personalTaskId, sortOrder: 0, name: '个人任务', target: null, dueDate: '2026-12-01', status: 'pending' }] },
        { id: formalPlanId, source: 'formal', title: '正式实习规划',
          items: [{ id: formalTaskId, sortOrder: 0, name: '正式任务', target: null, dueDate: '2026-12-02', status: 'done' }] },
      ],
    }], mentors: [], records: [] })
  await settle()
  const versions = h.requests.findIndex(item => item.url.includes('/versions'))
  if (versions >= 0) h.respond(versions, { ok: true, revisions: [] })
  await settle()
  assert.equal(page.data.sourcePlanId, formalPlanId)
  assert.equal(page.data.title, '正式实习规划')
  assert.equal(page.data.items[0].name, '正式任务')
  assert.equal(page.data.focusTaskIndex, 0)

  page.loadPlan = async () => {}
  const saving = page.onSave()
  await settle()
  const save = h.requests.findIndex(item => item.method === 'PUT' && item.url.includes('/me/classroom/plans/senior-fall/internship'))
  assert.ok(save >= 0)
  assert.equal(h.requests[save].data.sourcePlanId, formalPlanId)
  h.respond(save, { ok: true, plan: { id: formalPlanId, status: 'saved' } })
  await saving
})

test('opportunity and mine clear account-owned lists when hidden', () => {
  const h = harness()
  const news = h.page('pages/news/news')
  news.setData({ favorites:[{postId:'old-article'}], retiring:[{id:'old-article'}],
    articles:[{id:'old-article'}], allArticles:[{id:'old-article'}] })
  news.onHide()
  assert.equal(news.data.favorites.length, 0)
  assert.equal(news.data.articles.length, 0)
  const profile = h.page('pages/profile/profile')
  profile.setData({ identities:[{id:'old-identity'}], favorites:[{postId:'old-article'}],
    favoritesVisible:true, identityInput:'old-code' })
  profile.onHide()
  assert.equal(profile.data.identities.length, 0)
  assert.equal(profile.data.favorites.length, 0)
  assert.equal(profile.data.identityInput, '')
})

test('internal ID search, four Chinese states and actions follow real status and binding', () => {
  const { filterInternalIds, internalIdView } = harness().load('utils/admin-id-view')
  const rows = [
    { id: 'a', businessId: 'JCS-123456', type: 'student', status: 'available', userId: null, claimedAt: null },
    { id: 'b', businessId: 'JCT-222222', type: 'teacher', status: 'claimed', userId: id },
    { id: 'c', businessId: 'JCT-333333', type: 'teacher', status: 'disabled', userId: secondId, claimedAt: '2026-01-01' },
    { id: 'd', businessId: 'JCA-444444', type: 'admin', status: 'disabled', userId: null, claimedAt: '2026-01-01' },
  ]
  assert.equal(filterInternalIds(rows, 'jcs 123', 0)[0].id, 'a')
  assert.equal(filterInternalIds(rows, '', 3)[0].id, 'c')
  assert.equal(rows.map(r => internalIdView(r).statusLabel).join(','), '未认领,已认领,已暂停,已撤销')
  assert.equal(internalIdView(rows[1], id).actions.length, 0)
  assert.equal(internalIdView(rows[2]).actions.join(','), '恢复编号,撤销授权')
  assert.equal(internalIdView(rows[0]).actions.join(','), '绑定账号,删除编号')
})

test('ID sensitive actions cancel safely, prevent duplicates and do not simulate failed writes', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('admin'))
  const p = h.page('pages/admin/admin'); p.data.internalIds = [{ id: 'a', businessId: 'JCS-123456', type: 'student', status: 'claimed', userId: secondId }]
  const event = { currentTarget: { dataset: { id: 'a' } } }; let writes = 0
  const write = async () => { writes++; throw Error('rejected') }
  p.confirmIdAction(event, '撤销授权', write, '解除绑定', true)
  assert.ok(h.modals[0].content.includes('JCS-123456'))
  p.confirmIdAction(event, '撤销授权', write, '解除绑定', true)
  assert.equal(h.modals.length, 1)
  await h.modals[0].success({ confirm: false }); assert.equal(writes, 0)
  p.confirmIdAction(event, '撤销授权', write, '解除绑定', true)
  await h.modals[1].success({ confirm: true }); assert.equal(writes, 1)
  assert.equal(p.data.internalIds[0].status, 'claimed'); assert.equal(p.data.actionLoading, false)
})

test('article reader removes duplicate fixed layout and hidden spacers but preserves normal content', () => {
  const { articleReaderNodes } = harness().load('utils/article-reader')
  const nodes = articleReaderNodes('<section style="padding:42px 24px;height:1200px"><p>正文第一段</p><p style="display:none;height:800px">hidden</p><img src="https://example.invalid/photo.jpg" style="width:530px;height:707px" style="max-width:100%;height:auto" /><p><strong>第二段</strong></p><table><tr><td>课程</td></tr></table></section>')
  const serialized = JSON.stringify(nodes)
  assert.ok(serialized.includes('正文第一段')); assert.ok(serialized.includes('第二段')); assert.ok(serialized.includes('photo.jpg')); assert.ok(serialized.includes('table'))
  assert.ok(!/707px|1200px|hidden/.test(serialized)); assert.ok(serialized.includes('height:auto'))
})

test('article reader never retains script, events, executable URLs or unsafe styles', () => {
  const { articleReaderNodes } = harness().load('utils/article-reader')
  const serialized = JSON.stringify(articleReaderNodes('<script>alert(1)</script><iframe src="https://evil.invalid">bad</iframe><p onclick="steal()" style="background:url(javascript:evil);position:fixed;top:0">安全正文</p><img src="javascript:evil" /><img data-src="https://example.invalid/real.png" onerror="evil()" />'))
  assert.ok(serialized.includes('安全正文')); assert.ok(serialized.includes('real.png'))
  assert.ok(!/script|iframe|onclick|onerror|alert|steal|javascript|position|evil/.test(serialized))
})

test('native role icons exist, remain small, and admin Mine has no duplicate operations', async () => {
  const h = harness(); h.nav.initializeNavigation(); h.auth.saveAuthResult(authFixture('admin'))
  for (const tab of h.tabs.slice(-4)) for (const key of ['iconPath','selectedIconPath']) {
    const data = fs.readFileSync(path.join(root, tab[key])); assert.ok(data.length < 10000); assert.equal(data.readUInt32BE(16), 64)
  }
  const p = h.page('pages/profile/profile'); p.onShow()
  h.respond(0, { ok: true, user: authFixture('admin').user, businessIdentity: null }); await settle()
  assert.ok(p.data.menus.every(m => !m.key.startsWith('admin-')))
  p.onHide()
  const c = h.component('role-shell', { kind:'admin', viewSlot:'home', phase:'ready' })
  c.observers['viewSlot, kind'].call(c,'home','admin')
  assert.equal(Array.from(c.data.actions,a=>a.key).join('|'),'mirror|users|assignments|articles|keys|grants|analytics')
  assert.equal(c.data.actions[0].key,'mirror')
})

test('server role replaces cached role; concurrent refresh is one read; staff is not admin', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('admin'))
  h.nav.initializeNavigation()
  const first = h.auth.refreshAuthResult(), second = h.auth.refreshAuthResult()
  assert.equal(first, second)
  assert.equal(h.requests.length, 1)
  h.respond(0, { ok: true, user: authFixture('staff').user, businessIdentity: null })
  await first
  assert.equal(h.auth.getSavedAuthResult().user.role, 'staff')
  assert.equal(h.tabs.slice(-4).map((item) => item.text).join('|'), '工作台|学员|辅导|我的')
  assert.equal(h.nav.routeAllowed('pages/admin/admin', 'staff'), false)
  assert.equal(h.nav.routeAllowed('pages/teacher-students/teacher-students', 'staff'), true)
})

test('401 invalidates auth and resets tabs; an older session 401 cannot clear a new account', async () => {
  const h = harness(); h.nav.initializeNavigation(); h.auth.saveAuthResult(authFixture('admin'))
  const oldRequest = h.load('utils/request').request('/me/profile').catch(() => {})
  h.auth.saveAuthResult(authFixture('teacher', secondId, 'new-test-session'))
  h.respond(0, { error: 'unauthorized' }, 401); await oldRequest
  assert.equal(h.auth.getSavedAuthResult().user.id, secondId)
  const freshRequest = h.load('utils/request').request('/me/profile').catch(() => {})
  h.respond(1, { error: 'unauthorized' }, 401); await freshRequest
  assert.equal(h.auth.getSavedAuthResult(), null)
  assert.equal(h.tabs.slice(-4).map((item) => item.text).join('|'), '今天|规划|机会|我的')
})

test('claim while validation is in flight is not overwritten by the old response', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('user'))
  const pending = h.auth.refreshAuthResult()
  h.auth.updateSavedIdentity('admin', { businessId: 'TEST-ONLY', type: 'admin', status: 'claimed' })
  h.respond(0, { ok: true, user: authFixture('user').user, businessIdentity: null }); await pending
  assert.equal(h.auth.getSavedAuthResult().user.role, 'admin')
  assert.equal(h.requests.length, 1) // No second WeChat bootstrap after claim.
})

test('unverified role never mounts a workbench and errors can be retried', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('admin'))
  const home = h.page('pages/index/index'); home.onShow()
  assert.equal(home.data.shellPhase, 'loading')
  assert.equal(home.data.shellKind, 'student')
  h.respond(0, { error: 'service_unavailable' }, 503); await settle()
  assert.equal(home.data.shellPhase, 'error')
  const retry = h.auth.refreshAuthResult()
  h.respond(1, { ok: true, user: authFixture('teacher').user, businessIdentity: null }); await retry
  assert.equal(home.data.shellKind, 'teacher')
  home.onHide()
})

test('all six role presentations select the expected stable native labels', async () => {
  for (const role of [null, 'user', 'student', 'teacher', 'staff', 'admin']) {
   for (const slot of ['index', 'classroom', 'news', 'profile']) {
    const h = harness(); h.nav.initializeNavigation()
    if (role) h.auth.saveAuthResult(authFixture(role))
    const home = h.page(`pages/${slot}/${slot}`); home.onShow()
    if (role) { h.respond(0, { ok: true, user: authFixture(role).user, businessIdentity: null }); await settle() }
    const expected = role === 'admin' ? '工作台|查阅|运营|我的' : role === 'teacher' || role === 'staff' ? '工作台|学员|辅导|我的' : '今天|规划|机会|我的'
    assert.equal(h.tabs.slice(-4).map((item) => item.text).join('|'), expected)
    assert.equal(home.data.shellPhase, 'ready')
    home.onHide()
   }
  }
})

test('late successful private response is discarded after an account switch', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture())
  const pending = h.load('utils/request').request('/me/profile')
  h.auth.saveAuthResult(authFixture('student', secondId, 'second-session'))
  h.respond(0, { profile: { university: '旧账号的测试值' } })
  await assert.rejects(pending, (error) => error.code === 'session_changed')
  assert.equal(h.auth.getSavedAuthResult().user.id, secondId)
})

test('miniprogram sources contain no retired CloudBase or CloudRun transport code', () => {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.ts')) files.push(full)
    }
  }
  walk(root)
  assert.ok(files.length > 0)
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8')
    assert.equal(source.includes('wx.cloud'), false, `${path.relative(root, file)} still references wx.cloud`)
    assert.equal(source.includes('callContainer'), false, `${path.relative(root, file)} still references callContainer`)
    assert.equal(/cloudrun/i.test(source), false, `${path.relative(root, file)} still references cloudrun`)
  }
})

test('professional slots expose existing matching actions and no staff admin destination', () => {
  for (const kind of ['teacher', 'admin']) {
    for (const slot of ['home', 'plan', 'opportunity']) {
      const h = harness(), component = h.component('role-shell', { phase: 'ready', kind, viewSlot: slot })
      component.observers['viewSlot, kind'].call(component, slot, kind)
      if(kind==='teacher'&&slot==='opportunity'){
        assert.equal(component.data.actions.length,0,'teacher guidance no longer repeats a growth-followup card')
        continue
      }
      assert.ok(component.data.actions.length > 0)
      for (const action of component.data.actions) {
        if(kind==='admin'){
          const route=action.url.split('?')[0].slice(1)
          assert.equal(h.nav.routeAllowed(route,'admin'),true)
          assert.equal(h.nav.routeAllowed(route,'teacher'),false)
        }else assert.equal(action.url,'/pages/teacher-students/teacher-students')
      }
      component.onAction({ currentTarget: { dataset: { key: component.data.actions[0].key } } })
      assert.equal(h.navigations[0].url,
        kind === 'admin' && component.data.actions[0].key === 'mirror'
          ? '/pages/classroom/classroom' : component.data.actions[0].url)
    }
  }
})

test('validated deep-link parameters survive login, never restore operations or across accounts', () => {
  const h = harness()
  h.nav.loginFor('pages/assessment-form/assessment-form', { id, section: 'research', run: 'true', token: 'secret' })
  h.nav.finishLoginNavigation(authFixture())
  assert.equal(h.navigations.at(-1).url, '/pages/assessment-form/assessment-form?id=' + id + '&section=research')
  h.auth.saveAuthResult(authFixture())
  h.nav.loginFor('pages/assessment-result/assessment-result', { id }, true)
  h.nav.finishLoginNavigation(authFixture('student', secondId, 'other-token'))
  assert.equal(h.navigations.at(-1).url, '/pages/profile/profile')
  assert.equal(h.nav.validateIntent('https://evil.invalid', {}), null)
  assert.equal(h.nav.validateIntent('constructor', {}), null)
  assert.equal(h.nav.validateIntent('__proto__', {}), null)
  assert.equal(h.nav.validateIntent('pages/assessment-form/assessment-form', { id: '../admin' }), null)
  assert.equal(h.nav.validateIntent('pages/assessment-form/assessment-form', { section: '%FF' }), null)
})

test('same-account reauthentication retains an editor instance and typed values', () => {
  const h = harness(), editor = { route: 'pages/assessment-form/assessment-form', options: { id }, typed: '未保存的输入' }
  h.setPages([editor, { route: 'pages/login/login' }])
  h.nav.loginFor(editor.route, editor.options, true, id)
  h.nav.finishLoginNavigation(authFixture())
  assert.equal(h.navigations.at(-1).api, 'navigateBack')
  assert.equal(editor.typed, '未保存的输入')
})

test('restricted cold launch waits for server validation and safe fallback works without a stack', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('admin')); h.setPages([{ route: 'pages/admin/admin' }])
  let initialized = 0
  h.nav.authorizePage('pages/admin/admin', { section: 'admin-news' }, () => { initialized++ })
  assert.equal(initialized, 0)
  h.respond(0, { ok: true, user: authFixture('staff').user, businessIdentity: null }); await settle()
  assert.equal(initialized, 0)
  h.nav.safeBack()
  assert.equal(h.navigations.at(-1).url, '/pages/profile/profile')
})

test('identity changes preserve account-owned result reads without enabling a new assessment', () => {
  const h = harness()
  for (const role of ['teacher', 'staff', 'admin']) {
    assert.equal(h.nav.routeAllowed('pages/assessment-result/assessment-result', role), true)
    assert.equal(h.nav.routeAllowed('pages/assessment-history/assessment-history', role), true)
    assert.equal(h.nav.routeAllowed('pages/assessment-form/assessment-form', role), false)
  }
})

test('admin switching to student refreshes role presentation and invalidates the old profile cache',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 const profile=h.page('pages/profile/profile')
 profile.onShow()
 const identities=[{id:'admin-id',businessId:'JCA-TEST',type:'admin',status:'claimed'},
  {id:'student-id',businessId:'JCS-TEST',type:'student',status:'claimed'}]
 h.respond(0,{ok:true,user:authFixture('admin').user,businessIdentity:null})
 h.respond(1,{ok:true,activeRole:'admin',identities});await settle()
 const cacheKey='jiuchen-academic-profile:'+id
 h.storage.set(cacheKey,{privateAcademicRecord:true})
 const flow=profile.onSwitchIdentity({currentTarget:{dataset:{role:'student'}}})
 await settle();const switched=h.requests.findIndex(r=>/\/me\/identities\/switch$/.test(r.url))
 assert.ok(switched>=0)
 h.respond(switched,{ok:true});await settle()
 const auth=h.requests.findIndex((r,i)=>i>switched&&/\/auth\/me$/.test(r.url))
 assert.ok(auth>=0)
 h.respond(auth,{ok:true,user:authFixture('student').user,businessIdentity:{businessId:'JCS-TEST',type:'student',status:'claimed'}})
 await settle();const loaded=h.requests.findIndex((r,i)=>i>auth&&/\/me\/identities$/.test(r.url))
 assert.ok(loaded>=0)
 h.respond(loaded,{ok:true,activeRole:'student',identities});await flow
 assert.equal(h.auth.getSavedAuthResult().user.role,'student')
 assert.equal(profile.data.role,'student')
 assert.ok(profile.data.menus.some(item=>item.key==='assessment'))
 assert.equal(h.storage.has(cacheKey),false)
})

test('editor auth gate hides revoked-role data, retains form and rejects an account switch', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  h.setPages([{ route: 'pages/plan-editor/plan-editor', options: { stage: 'junior-fall', type: 'gpa' } }])
  const gate = h.component('auth-gate'); gate.lifetimes.attached.call(gate)
  h.respond(0, { ok: true, user: authFixture('student').user, businessIdentity: null }); await settle()
  assert.equal(gate.data.visible, false)
  h.load('utils/session').clearApiSessionToken()
  assert.equal(gate.data.visible, true)
  assert.equal(gate.data.needsLogin, true)
  gate.onLogin()
  h.nav.finishLoginNavigation(authFixture('student', secondId, 'new-account'))
  assert.equal(h.navigations.at(-1).url, '/pages/profile/profile')
  gate.lifetimes.detached.call(gate)
})

test('hidden classroom cannot apply a late response from a previous identity', async () => {
  const h = harness(); h.auth.saveAuthResult(authFixture('student'))
  const page = h.page('pages/classroom/classroom'); page.onShow()
  h.respond(0, { ok: true, user: authFixture('student').user, businessIdentity: null }); await settle()
  page.onHide()
  const suggestionRequest = h.requests.findIndex((item) => item.url.endsWith('/me/classroom/stage-suggestion'))
  const stagesRequest = h.requests.findIndex((item) => item.url.endsWith('/classroom/stages'))
  const scheduleRequest = h.requests.findIndex((item) => item.url.includes('/schedule-imports/latest'))
  h.respond(stagesRequest, { stages: [{ code: 'junior-fall', label: '大三上', planTypes: [] }] })
  h.respond(suggestionRequest, { ok:true, currentStage:'junior-fall', suggestedStage:'junior-fall', mode:'manual' })
  // Schedule fetch is now stage-scoped and deferred until the first requests
  // settle. A hidden page must not even issue it, nor apply stale results.
  if (scheduleRequest >= 0) h.respond(scheduleRequest, { scheduleImport: null })
  await settle()
  assert.equal(page.data.studentName, '')
})

test('WXML is balanced and changed surfaces use real registered handlers', () => {
  const pages = ['index', 'classroom', 'news', 'profile', 'position', 'admin', 'news-detail', 'teacher-students', 'plan-editor']
  for (const name of pages) {
    const h = harness(), page = h.page(`pages/${name}/${name}`)
    const source = fs.readFileSync(path.join(root, `pages/${name}/${name}.wxml`), 'utf8')
    const stack = []
    for (const match of source.matchAll(/<(?:[^"'>]|"[^"]*"|'[^']*')+>/g)) {
      const tag = match[0]; if (tag.startsWith('<!--')) continue
      const name = tag.match(/^<\/?([\w-]+)/)?.[1]; if (!name) continue
      if (tag.startsWith('</')) assert.equal(stack.pop(), name)
      else if (!tag.endsWith('/>')) stack.push(name)
    }
    assert.equal(stack.length, 0)
    for (const match of source.matchAll(/(?:bindtap|binderror)="(\w+)"/g)) assert.equal(typeof page[match[1]], 'function', `${name}: ${match[1]}`)
  }
})


test('role-shell uses an ordinary view-slot property instead of reserved WXML slot and shows distinct role tabs', () => {
  const component = fs.readFileSync(path.join(root, 'components/role-shell/role-shell.ts'), 'utf8')
  const template = fs.readFileSync(path.join(root, 'components/role-shell/role-shell.wxml'), 'utf8')
  const expected = {
    index: 'home',
    classroom: 'plan',
    news: 'opportunity',
    profile: 'mine',
  }
  assert.match(component, /viewSlot:\s*\{\s*type:\s*String/)
  assert.match(component, /'viewSlot, kind'/)
  assert.doesNotMatch(template, /\bslot\s*!==\s*'mine'/)
  for (const [page, slot] of Object.entries(expected)) {
    const html = fs.readFileSync(path.join(root, `pages/${page}/${page}.wxml`), 'utf8')
    assert.ok(html.includes(`<role-shell view-slot="${slot}"`), `${page} binds the explicit view-slot value`)
    assert.ok(!html.includes('<role-shell slot='), `${page} must not use native slot attribute`)
  }
  for (const kind of ['admin', 'teacher']) {
    const h = harness(), cmp = h.component('role-shell', { phase:'ready', kind, viewSlot:'mine' })
    cmp.observers['viewSlot, kind'].call(cmp, 'mine', kind)
    assert.equal(cmp.data.actions.length, 0, 'Mine must never duplicate Workbench actions')
    const home = h.component('role-shell', { phase:'ready', kind, viewSlot:'home' })
    home.observers['viewSlot, kind'].call(home, 'home', kind)
    assert.ok(home.data.actions.length > 0)
  }
})

test('planning header distinguishes saved current stage and exposes an always-visible horizontal semester rail', () => {
  const html = fs.readFileSync(path.join(root, 'pages/classroom/classroom.wxml'), 'utf8')
  assert.match(html, /本周课表/)
  assert.match(html, /当前档案阶段/)
  assert.match(html, /档案保存：\{\{actualStageLabel\}\}/)
  assert.match(html, /class="semester-rail" scroll-x/)
  assert.match(html, /wx:for="\{\{stages\}\}"/)
  assert.doesNotMatch(html, /wx:if="\{\{stagePickerOpen\}\}"/)
  assert.match(html, /bindtap="onToggleStageCalibration"/)
})

test('new user and each claimed business role receive a separate, dismissible 4-step guide', () => {
  const h = harness()
  const first = h.component('first-use-guide')
  first.lifetimes.attached.call(first)
  h.auth.saveAuthResult(authFixture('user'))
  assert.equal(first.data.active, true)
  assert.equal(first.data.count, 4)
  assert.match(first.data.title, /欢迎/)
  first.onNext()
  assert.equal(first.data.current, 1)
  first.onSkip()
  assert.equal(first.data.active, false)

  h.auth.saveAuthResult(authFixture('student'))
  assert.equal(first.data.active, true, 'new claimed role gets fresh guide')
  assert.match(first.data.title, /学员/)
  first.onSkip()

  h.auth.saveAuthResult(authFixture('admin'))
  assert.equal(first.data.active, true)
  assert.match(first.data.title, /管理员/)
  first.onSkip()

  h.auth.saveAuthResult(authFixture('admin'))
  assert.equal(first.data.active, false, 'same account/role not repeatedly shown')
  first.lifetimes.detached.call(first)
  for (const page of ['index', 'classroom', 'news', 'profile']) {
    const wxml = fs.readFileSync(path.join(root, `pages/${page}/${page}.wxml`), 'utf8')
    assert.ok(wxml.includes('<first-use-guide'))
  }
})

test('schedule picker accepts Monday only and keeps last saved date on a failed PUT', async () => {
  const h=harness();h.auth.saveAuthResult(authFixture('student'))
  const page=h.page('pages/schedule-import/schedule-import')
  const course={name:'分布式能源',day:'周一',dayIndex:1,slot:'第1-2节',
    startSection:1,endSection:2,time:null,location:null,teacher:null,
    weeks:'1-16周',raw:'分布式能源'}
  page.setData({importId:'schedule-1',stageChoice:'senior-fall',
    schedule:{sourceType:'image',stageCode:'senior-fall',courses:[course],warnings:[],
      termStartDate:null,editedAt:null},termStartDate:''})
  page.onTermStartChange({detail:{value:'2026-09-06'}})
  assert.equal(h.requests.length,0)
  assert.equal(page.data.termStartDate,'')
  assert.match(h.modals.at(-1).content,/不是星期一/)

  page.onTermStartChange({detail:{value:'2026-09-07'}})
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].method,'PUT')
  assert.ok(h.requests[0].url.endsWith('/term-start-date'))
  assert.equal(h.requests[0].data.termStartDate,'2026-09-07')
  assert.deepEqual(Object.keys(h.requests[0].data),['termStartDate'])
  assert.equal(page.data.termStartDate,'')
  h.respond(0,{ok:false,error:'invalid_schedule_edit_payload'},400)
  await settle()
  assert.equal(page.data.termStartDate,'')
  assert.equal(page.data.schedule.courses.length,1)
  assert.match(page.data.saveError,/课表暂未通过保存校验/)
  assert.doesNotMatch(page.data.saveError,/HTTP|invalid_schedule_edit_payload/)
  assert.match(h.modals.at(-1).content,/原日期未被更改/)
})

test('schedule start-date edit sends only metadata and commits after server acknowledgement', async()=>{
  const h=harness();h.auth.saveAuthResult(authFixture('student'))
  const page=h.page('pages/schedule-import/schedule-import')
  page.setData({importId:'schedule-1',schedule:{sourceType:'image',stageCode:'senior-fall',
    courses:[],warnings:[],termStartDate:null},termStartDate:''})
  page.onTermStartChange({detail:{value:'2026-09-07'}})
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].data.termStartDate,'2026-09-07')
  assert.deepEqual(Object.keys(h.requests[0].data),['termStartDate'])
  assert.equal(page.data.termStartDate,'')
  h.respond(0,{ok:true,termStartDate:'2026-09-07'})
  await settle()
  assert.equal(page.data.termStartDate,'2026-09-07')
  assert.equal(page.data.schedule.termStartDate,'2026-09-07')
  assert.equal(page.data.currentWeek > 0, true)
})

test('returning to schedule page rereads latest saved term and does not replace an active edit', async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/schedule-import/schedule-import')
 page.editorOwner=id
 page.setData({importId:'old',schedule:{stageCode:'junior-fall',termStartDate:null,courses:[],warnings:[]}})
 page.onShow()
 assert.equal(h.requests.length,1)
 h.respond(0,{ok:true,import:{id:'new',fileName:'课表.xlsx',schedule:{stageCode:'junior-spring',termStartDate:'2026-09-07',courses:[],warnings:[]}}})
 await settle()
 assert.equal(page.data.importId,'new')
 assert.equal(page.data.stageChoiceLabel,'大三下')
 assert.equal(page.data.termStartDate,'2026-09-07')
 // Loading the saved import also refreshes its associated course facts.
 assert.equal(h.requests.length,2)
 h.respond(1,{ok:true,facts:[]})
 await settle()
 page.setData({editing:true})
 page.onShow()
 assert.equal(h.requests.length,2,'showing an active edit does not reread or replace it')
})

test('old backend missing date-only route NEVER resubmits the entire timetable', async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/schedule-import/schedule-import')
 const course={name:'物理',day:'周一',dayIndex:1,slot:'第1-2节',startSection:1,
  endSection:2,time:null,location:null,teacher:null,weeks:null,raw:'物理'}
 page.setData({importId:'schedule-1',schedule:{sourceType:'image',stageCode:'senior-fall',
  courses:[course],warnings:[],termStartDate:null},termStartDate:''})
 page.onTermStartChange({detail:{value:'2026-09-07'}})
 assert.equal(h.requests.length,1)
 h.respond(0,{statusCode:404,error:'Not Found',
   message:'Route PUT:/me/classroom/schedule-imports/schedule-1/term-start-date not found'},404)
 await settle()
 assert.equal(h.requests.length,1,'no unsafe legacy PUT fallback')
 assert.equal(page.data.termStartDate,'')
 assert.equal(page.data.schedule.courses.length,1)
 assert.match(page.data.saveError,/当前暂不能保存第一周日期/)
 assert.doesNotMatch(page.data.saveError,/HTTP|backend_version_mismatch/)
})
test('horizontal planning selector keeps all academic terms and holidays reachable above the week card',()=>{
 const wxml=fs.readFileSync(path.join(root,'pages/classroom/classroom.wxml'),'utf8')
 const css=fs.readFileSync(path.join(root,'pages/classroom/classroom.wxss'),'utf8')
 assert.match(wxml,/class="stage-picker surface"/)
 assert.match(wxml,/class="semester-rail" scroll-x/)
 assert.match(wxml,/wx:for="\{\{stages\}\}"/)
  assert.match(wxml,/档案保存：\{\{actualStageLabel\}\}/)
  assert.match(wxml,/查看完整课表/)
  const stageCard = wxml.indexOf('class="stage-picker surface"')
  const planningCard = wxml.indexOf('class="planning-card surface"')
  const weekCard = wxml.indexOf('class="week-card surface"')
  assert.ok(stageCard >= 0 && stageCard < planningCard && planningCard < weekCard)
  assert.match(wxml.slice(planningCard, weekCard), /wx:if="\{\{plans.length > 0\}\}"/)
  assert.ok(wxml.indexOf('wx:if="{{weekExpanded}}"') > weekCard)
  assert.doesNotMatch(wxml, /selectedView/)
 assert.match(css,/\.semester-rail-row\{[^}]*display:flex/)
 const page=harness().page('pages/classroom/classroom')
 assert.equal(page.data.stages.length,15)
 assert.ok(page.data.stages.some(stage=>stage.code==='junior-winter'&&stage.mode==='holiday'))
 page.onStageChange({currentTarget:{dataset:{code:'junior-winter'}}})
 assert.equal(page.data.currentStageCode,'junior-winter')
})

test('setting the viewed stage requires confirmation and reloads only after server success',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
 page.setData({currentStageCode:'junior-fall',currentStageLabel:'大三上',actualStageCode:'freshman-fall',actualStageKnown:true,stageModeKnown:true,stageMode:null})
 let reloads=0;page.initializeClassroom=async()=>{reloads++;page.viewGeneration++;page.setData({actualStageCode:'junior-fall',stageMode:'manual',actualStageKnown:true,stageModeKnown:true})}
 page.onSetViewedStage();assert.equal(h.requests.length,0)
 h.modals[0].success({confirm:false});assert.equal(h.requests.length,0)
 page.onSetViewedStage();page.viewGeneration++;h.modals[1].success({confirm:true});assert.equal(h.requests.length,0)
 page.onSetViewedStage();h.modals[2].success({confirm:true})
 assert.equal(h.requests[0].method,'PUT');assert.match(h.requests[0].url,/\/me\/classroom\/current-stage$/)
 assert.equal(h.requests[0].data.expectedCurrentStage,'freshman-fall')
 h.respond(0,{ok:true,currentStage:'junior-fall',mode:'manual'});await settle()
 assert.equal(reloads,0,'a save response alone cannot confirm persisted state')
 assert.match(h.requests[1].url,/\/me\/classroom\/stage-suggestion$/)
 h.respond(1,{ok:true,currentStage:'junior-fall',mode:'manual',suggestedStage:'sophomore-fall'});await settle();await settle()
 assert.equal(reloads,1)
})

test('manual calibration distinguishes unsupported, session, permission, conflict and service failures',async()=>{
 const cases=[
  [404,{message:'Route PUT:/me/classroom/current-stage not found',error:'Not Found'},/尚未支持.*更新服务/],
  [401,{error:'unauthorized'},/登录已失效/],
  [403,{error:'student_stage_edit_forbidden'},/学员身份/],
  [409,{error:'current_stage_changed'},/重新读取/],
  [500,{error:'internal_server_error',message:'synthetic confidential server detail'},/服务暂不可用/],
  [400,{error:'unrecognized_failure'},/联系客服/],
 ]
 for(const [status,payload,expected] of cases){
  const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
  const toasts=[];h.wx.showToast=o=>toasts.push(o)
  page.setData({actualStageCode:'freshman-fall',actualStageKnown:true,stageModeKnown:true,stageMode:null,stageCalibrationMode:true})
  const saving=page.saveCurrentStage('senior-fall','freshman-fall','manual',null)
  assert.equal(h.requests[0].method,'PUT')
  assert.deepEqual(JSON.parse(JSON.stringify(h.requests[0].data)),{stageCode:'senior-fall',expectedCurrentStage:'freshman-fall',mode:'manual',expectedMode:null})
  h.respond(0,payload,status);await saving
  assert.match(page.data.stageSaveError,expected)
  assert.doesNotMatch(page.data.stageSaveError,/confidential|internal_server_error/)
  assert.equal(page.data.actualStageCode,'freshman-fall');assert.equal(page.data.stageChangeBusy,false)
  assert.equal(page.data.stageCalibrationMode,true,'failed save keeps the selection recovery available')
  assert.equal(toasts.some(t=>t.icon==='success'),false);assert.equal(h.requests.length,1)
 }
})

test('calibration verifies the stage and mode then rereads the official classroom without enabling auto',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
 page.selectedOwner=id;page.setData({actualStageCode:'freshman-fall',actualStageKnown:true,stageModeKnown:true,stageMode:null})
 const toasts=[];h.wx.showToast=o=>toasts.push(o)
 const saving=page.saveCurrentStage('senior-fall','freshman-fall','manual',null)
 h.respond(0,{ok:true,currentStage:'senior-fall',mode:'manual'});await settle()
 assert.equal(toasts.length,0)
 h.respond(1,{ok:true,currentStage:'senior-fall',mode:'manual',suggestedStage:'sophomore-fall'});await settle()
 const stages=h.requests.findIndex((r,i)=>i>1&&r.url.endsWith('/classroom/stages'))
 const suggestion=h.requests.findIndex((r,i)=>i>1&&r.url.endsWith('/me/classroom/stage-suggestion'))
 h.respond(stages,{ok:true,stages:page.data.stages})
 h.respond(suggestion,{ok:true,currentStage:'senior-fall',mode:'manual',suggestedStage:'sophomore-fall'});await settle()
 const classroom=h.requests.findIndex(r=>r.url.endsWith('/me/classroom?stage=senior-fall'))
 assert.ok(classroom>=0)
 h.respond(classroom,{ok:true,student:{name:'合成学员',currentStage:'senior-fall'},stage:page.data.stages.find(s=>s.code==='senior-fall'),plans:[],mentors:[],records:[],showGuidance:false,guidanceRecordsReady:true})
 await saving
 assert.equal(page.data.actualStageCode,'senior-fall');assert.equal(page.data.stageMode,'manual')
 assert.equal(page.data.currentStageCode,'senior-fall');assert.equal(page.data.stageScheduleSafe,true)
 assert.equal(h.requests.filter(r=>r.method==='PUT').length,1)
 assert.equal(toasts.at(-1).icon,'success');assert.equal(page.data.stageSaveError,'')
})

test('calibration cannot report success from malformed save responses or mismatched/failed readback',async()=>{
 for(const readback of [null,{currentStage:'freshman-fall',mode:'manual'},{currentStage:'senior-fall',mode:'auto'},'unavailable']){
  const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
  const toasts=[];h.wx.showToast=o=>toasts.push(o)
  page.setData({actualStageCode:'freshman-fall'})
  const pending=page.saveCurrentStage('senior-fall','freshman-fall','manual')
  h.respond(0,{ok:true,currentStage:'senior-fall',...(readback===null?{}:{mode:'manual'})});await settle()
  if(readback!==null){
   if(readback==='unavailable')h.respond(1,{error:'internal_server_error'},500)
   else h.respond(1,{ok:true,...readback,suggestedStage:null})
  }
  await pending
  assert.equal(toasts.some(t=>t.icon==='success'),false)
  assert.equal(page.data.actualStageCode,'freshman-fall')
  assert.match(page.data.stageSaveError,readback===null?/响应不完整/:/暂未核实结果/)
 }
})

test('read-only calibration writes nothing and a hidden page ignores a late save',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
 h.load('utils/read-only-context').setReadOnlyContext({kind:'student',id:secondId,role:'student',name:'合成只读',businessId:'synthetic',operatorUserId:id,readToken:'ro.synthetic',expiresAt:'2099-01-01T00:00:00Z'})
 await page.saveCurrentStage('senior-fall','freshman-fall');assert.equal(h.requests.length,0)
 h.load('utils/read-only-context').clearReadOnlyContext()
 const saving=page.saveCurrentStage('senior-fall','freshman-fall');page.onHide()
 h.respond(0,{ok:true,currentStage:'senior-fall',mode:'manual'});await saving
 assert.equal(h.requests.length,1);assert.equal(page.data.actualStageCode,'')
})

test('manual calibration omits stale compare tokens when stage lookup failed', () => {
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
 page.setData({actualStageKnown:false,stageModeKnown:false,actualStageCode:'',stageMode:null,stageCalibrationMode:true})
 page.onStageChange({currentTarget:{dataset:{code:'junior-winter'}}})
 assert.equal(h.requests.length,1);assert.equal(h.requests[0].method,'PUT')
 assert.equal(h.requests[0].data.stageCode,'junior-winter')
 assert.equal(Object.hasOwn(h.requests[0].data,'expectedCurrentStage'),false)
 assert.equal(Object.hasOwn(h.requests[0].data,'expectedMode'),false)
})

test('stage resolution updates opted-in auto and unset stages, while preserving existing manual choices',async()=>{
 for (const first of [
  {currentStage:'freshman-fall',mode:'auto'},
  {currentStage:null,mode:null},
 ]) {
  const h=harness();h.auth.saveAuthResult(authFixture());const pending=h.load('utils/current-stage').resolveCurrentStage()
  h.respond(0,{ok:true,...first,suggestedStage:'sophomore-fall'});await settle()
  assert.equal(h.requests[1].method,'PUT');assert.equal(h.requests[1].data.expectedCurrentStage,first.currentStage)
  assert.equal(h.requests[1].data.expectedMode,first.mode);assert.equal(h.requests[1].data.mode,'auto')
  h.respond(1,{ok:true,currentStage:'sophomore-fall',mode:'auto'});const result=await pending
  assert.equal(result.stage,'sophomore-fall');assert.equal(result.scheduleSafe,true)
 }
 for (const mode of [null,'manual']) {
  const h=harness();h.auth.saveAuthResult(authFixture());const pending=h.load('utils/current-stage').resolveCurrentStage()
  h.respond(0,{ok:true,currentStage:'freshman-fall',mode,suggestedStage:'sophomore-fall'});const result=await pending
  assert.equal(h.requests.length,1);assert.equal(result.stage,'freshman-fall');assert.ok(result.notice)
  assert.equal(result.scheduleSafe,mode==='manual')
 }
})

test('stage resolution adopts auto mode when a legacy saved stage already matches the enrollment-year suggestion',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const pending=h.load('utils/current-stage').resolveCurrentStage()
 h.respond(0,{ok:true,currentStage:'freshman-fall',mode:null,suggestedStage:'freshman-fall'});await settle()
 assert.equal(h.requests[1].method,'PUT')
 assert.equal(h.requests[1].data.stageCode,'freshman-fall')
 assert.equal(h.requests[1].data.mode,'auto')
 assert.equal(h.requests[1].data.expectedCurrentStage,'freshman-fall')
 h.respond(1,{ok:true,currentStage:'freshman-fall',mode:'auto'})
 const result=await pending
 assert.equal(result.mode,'auto');assert.equal(result.scheduleSafe,true)
})

test('stage resolution rejects stale identity and rechecks concurrent mode changes',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const pending=h.load('utils/current-stage').resolveCurrentStage()
 h.respond(0,{ok:true,currentStage:'freshman-fall',mode:'auto',suggestedStage:'sophomore-fall'});await settle()
 h.respond(1,{error:'current_stage_changed'},409);await settle()
 h.respond(2,{ok:true,currentStage:'junior-fall',mode:'manual',suggestedStage:'sophomore-fall'})
 const result=await pending;assert.equal(result.stage,'junior-fall');assert.equal(result.mode,'manual');assert.equal(h.requests.length,3)
 const other=harness();other.auth.saveAuthResult(authFixture());const stale=other.load('utils/current-stage').resolveCurrentStage()
 other.auth.saveAuthResult(authFixture('student',secondId,'different-token'))
 other.respond(0,{ok:true,currentStage:null,mode:null,suggestedStage:'sophomore-fall'})
 await assert.rejects(stale);assert.equal(other.requests.length,1)
})

test('stage resolution keeps missing enrollment and non-student identities safe',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const pending=h.load('utils/current-stage').resolveCurrentStage()
 h.respond(0,{ok:true,currentStage:null,mode:null,suggestedStage:null});const result=await pending
 assert.equal(result.stage,null);assert.equal(result.scheduleSafe,false);assert.match(result.notice,/入学年份/);assert.equal(h.requests.length,1)
 const teacher=harness();teacher.auth.saveAuthResult(authFixture('teacher'))
 await assert.rejects(teacher.load('utils/current-stage').resolveCurrentStage());assert.equal(teacher.requests.length,0)
})

test('home uses the resolved automatic stage for plans and its matching schedule',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/index/index');page.onShow()
 h.respond(0,{ok:true,user:authFixture().user,businessIdentity:null});await settle()
 const find=(part)=>h.requests.findIndex(r=>r.url.includes(part))
 h.respond(find('/me/classroom/stage-suggestion'),{ok:true,currentStage:'freshman-fall',mode:'auto',suggestedStage:'sophomore-fall'});await settle()
 h.respond(find('/me/classroom/current-stage'),{ok:true,currentStage:'sophomore-fall',mode:'auto'});await settle()
 const classroom=find('/me/classroom?stage=sophomore-fall');assert.ok(classroom>=0)
 h.respond(classroom,{ok:true,student:{currentStage:'sophomore-fall'},stage:{code:'sophomore-fall'},plans:[],mentors:[],records:[]});await settle()
 assert.match(h.requests[find('/schedule-imports/latest')].url,/stageCode=sophomore-fall/)
 assert.equal(page.data.planStageLabel,'大二上');page.onHide()
})

test('home does not show an old schedule when legacy stage and suggestion disagree',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/index/index');page.onShow()
 h.respond(0,{ok:true,user:authFixture().user,businessIdentity:null});await settle()
 const find=(part)=>h.requests.findIndex(r=>r.url.includes(part))
 h.respond(find('/me/classroom/stage-suggestion'),{ok:true,currentStage:'freshman-fall',mode:null,suggestedStage:'sophomore-fall'});await settle()
 h.respond(find('/me/classroom?stage=freshman-fall'),{ok:true,student:{currentStage:'freshman-fall'},stage:{code:'freshman-fall'},plans:[],mentors:[],records:[]});await settle()
 assert.match(page.data.stageNotice,/建议不同/);assert.match(page.data.scheduleError,/尚未确认/)
 assert.equal(h.requests.some(r=>r.url.includes('/schedule-imports/latest')),false);page.onHide()
})

test('planning loads plans for the viewed stage and timetable for the saved stage',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/classroom/classroom')
 const pending=page.initializeClassroom();const find=(part)=>h.requests.findIndex(r=>r.url.includes(part))
 h.respond(find('/classroom/stages'),{ok:true,stages:[{code:'sophomore-fall',label:'大二上',mode:'term',description:'正常学期',planTypes:['gpa']}]})
 h.respond(find('/me/classroom/stage-suggestion'),{ok:true,currentStage:'freshman-fall',mode:'auto',suggestedStage:'sophomore-fall'});await settle()
 h.respond(find('/me/classroom/current-stage'),{ok:true,currentStage:'sophomore-fall',mode:'auto'});await settle()
 h.respond(find('/me/classroom?stage=sophomore-fall'),{ok:true,student:{name:'测试',currentStage:'sophomore-fall'},stage:{code:'sophomore-fall'},plans:[],mentors:[],records:[],showGuidance:true,guidanceRecordsReady:true});await settle()
  await pending
 assert.equal(page.data.actualStageCode,'sophomore-fall');assert.equal(page.data.currentStageCode,'sophomore-fall')
  const latest=find('/schedule-imports/latest');assert.notEqual(latest,-1);assert.match(h.requests[latest].url,/stageCode=sophomore-fall/);h.respond(latest,{ok:true,import:null});await settle()
  assert.equal(page.data.weekExpanded,false)
})
test('account settings stay reachable without exposing destructive actions on the main Mine surface',()=>{
 const h=harness(),page=h.page('pages/profile/profile')
 const wxml=fs.readFileSync(path.join(root,'pages/profile/profile.wxml'),'utf8')
 assert.match(wxml,/wx:if="\{\{accountSettingsOpen\}\}" class="account-actions"/)
 assert.equal(page.data.accountSettingsOpen,false)
 page.onToggleAccountSettings();assert.equal(page.data.accountSettingsOpen,true)
 page.onToggleAccountSettings();assert.equal(page.data.accountSettingsOpen,false)
 assert.match(wxml,/bindtap="onLogout"/)
 assert.match(wxml,/bindtap="onDeleteAccount"/)
})
test('Monday-only selector exposes exactly the Mondays of a selected month', () => {
  const h=harness()
  const page=h.page('pages/schedule-import/schedule-import')
  page.setData({schedule:{sourceType:'image',stageCode:'senior-fall',courses:[],warnings:[]},termStartDate:'2026-09-07'})
  page.onOpenMondayPicker()
  assert.equal(page.data.mondayPickerOpen,true)
  assert.deepEqual(Array.from(page.data.mondayOptions,o=>o.date),['2026-09-07','2026-09-14','2026-09-21','2026-09-28'])
  assert.equal(page.data.mondayOptions.some(o=>o.date==='2026-09-06'),false)
  page.onChangeMondayMonth({currentTarget:{dataset:{delta:1}}})
  assert.equal(page.data.mondayMonth,'2026年10月')
  assert.equal(page.data.mondayOptions.length,4)
})

test('school filter drawer supports staged compound selection and cancellation', () => {
  const h=harness(),p=h.page('packages/schools/directory/directory')
  assert.equal(p.data.resultCount,172)
  p.onOpenFilter()
  p.onFilterRegion({currentTarget:{dataset:{region:'北京'}}})
  p.onFilterLevel({currentTarget:{dataset:{level:'doubleFirst'}}})
  p.onFilterGroup({currentTarget:{dataset:{group:'defense7'}}})
  p.onFilterAffiliation({currentTarget:{dataset:{affiliation:'miit'}}})
  assert.equal(p.data.previewCount,2)
  assert.equal(p.data.resultCount,172,'drawer must not mutate list until apply')
  p.onCloseFilter()
  assert.equal(p.data.resultCount,172,'cancel restores committed filters')
  p.onOpenFilter()
  p.onFilterRegion({currentTarget:{dataset:{region:'北京'}}})
  p.onFilterLevel({currentTarget:{dataset:{level:'doubleFirst'}}})
  p.onFilterGroup({currentTarget:{dataset:{group:'defense7'}}})
  p.onFilterAffiliation({currentTarget:{dataset:{affiliation:'miit'}}})
  p.onFilterApply()
  assert.equal(p.data.schools.length,2)
  assert.equal(p.data.schools[0].name,'北京航空航天大学')
  assert.equal(p.data.schools[1].name,'北京理工大学')
  p.onOpenFilter()
  p.onFilterSchool({currentTarget:{dataset:{name:'北京理工大学'}}})
  assert.equal(p.data.previewCount,1)
  p.onFilterApply()
  assert.equal(p.data.schools.length,1)
  p.onOpenFilter()
  p.onFilterReset()
  assert.equal(p.data.previewCount,172)
  p.onFilterApply()
  p.onGroup({currentTarget:{dataset:{group:'defense7'}}})
  assert.equal(p.data.schools.length,7,'quick circle should show its complete membership')
})

test('school directory lazily renders cards without truncating the full result count',()=>{
 const h=harness(),p=h.page('packages/schools/directory/directory')
 assert.equal(p.data.resultCount,172)
 assert.equal(p.data.schools.length,36)
 p.onReachBottom()
 assert.equal(p.data.schools.length,72)
 p.onLoadMore()
 assert.equal(p.data.schools.length,108)
 for(let i=0;i<10;i++)p.onReachBottom()
 assert.equal(p.data.schools.length,172)
 p.onLoadMore()
 assert.equal(p.data.schools.length,172)
})

test('teacher read-only entry opens the existing native student tabs without changing login',async()=>{
  const h=harness(),uuid='10000000-0000-4000-8000-000000000001'
  h.auth.saveAuthResult(authFixture('teacher'))
  const page=h.page('packages/read-only/view/view')
  page.onLoad({kind:'student',id:uuid})
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].method,'GET')
  assert.ok(h.requests[0].url.includes('/me/read-only/context?kind=student&id='+uuid))
  const fake={ok:true,operatorUserId:id,readToken:'ro.synthetic',expiresAt:'2099-01-01',subject:{id:uuid,kind:'student',role:'student',name:'合成学员',businessId:'JCS-SYNTHETIC'}}
  h.respond(0,fake)
  await settle()
  assert.equal(h.navigations[0].api,'switchTab');assert.equal(h.navigations[0].url,'/pages/index/index')
  assert.equal(h.load('utils/read-only-context').getReadOnlyContext().role,'student')
  assert.equal(h.auth.getSavedAuthResult().user.role,'teacher')
  assert.ok(h.requests.every(x=>x.method==='GET'))
})
test('teacher cannot enter a teacher mirror, ordinary student cannot enter either mirror',()=>{
  const t=harness();t.auth.saveAuthResult(authFixture('teacher'))
  const teacherPage=t.page('packages/read-only/view/view')
  teacherPage.onLoad({kind:'teacher',id:'10000000-0000-4000-8000-000000000002'})
  assert.match(teacherPage.data.error,/无权/)
  assert.equal(t.requests.length,0)
  const u=harness();u.auth.saveAuthResult(authFixture('student'))
  const studentPage=u.page('packages/read-only/view/view')
  studentPage.onLoad({kind:'student',id:'10000000-0000-4000-8000-000000000001'})
  assert.match(studentPage.data.error,/无权/)
  assert.equal(u.requests.length,0)
})
test('administrator teacher view uses teacher four-tab labels while retaining the original session',async()=>{
  const h=harness();h.auth.saveAuthResult(authFixture('admin'))
  const page=h.page('packages/read-only/view/view')
  const id='10000000-0000-4000-8000-000000000002'
  page.onLoad({kind:'teacher',id})
  assert.equal(h.requests.length,1)
  h.respond(0,{ok:true,operatorUserId:authFixture('admin').user.id,readToken:'ro.synthetic',expiresAt:'2099-01-01',subject:{id,kind:'teacher',role:'teacher',name:'合成老师',businessId:'JCT-SYNTHETIC'}})
  await settle()
  assert.equal(h.navigations[0].url,'/pages/index/index')
  let role
  h.nav.observeShell(state=>role=state.auth?.user.role)
  h.respond(1,{ok:true,user:authFixture('admin').user,businessIdentity:null});await settle()
  assert.equal(role,'teacher')
  assert.deepEqual(Array.from(h.nav.TAB_LABELS.teacher),['工作台','学员','辅导','我的'])
  assert.ok(h.requests.every(x=>x.method==='GET'))
  assert.equal(h.auth.getSavedAuthResult().user.role,'admin')
})

test('read-only native reads use target header; writes never leave client; exit discards late target reads',async()=>{
  const h=harness(),sid='10000000-0000-4000-8000-000000000001'
  h.auth.saveAuthResult(authFixture('teacher'))
  const view=h.load('utils/read-only-context')
  view.setReadOnlyContext({kind:'student',id:sid,role:'student',name:'合成',businessId:'JCS-SYNTHETIC',operatorUserId:id,readToken:'ro.synthetic',expiresAt:'2099-01-01'})
  const api=h.load('utils/request')
  await assert.rejects(api.request('/me/classroom/plans','PUT',{}),/read_only_write_forbidden/)
  assert.equal(h.requests.length,0)
  const read=api.request('/me/classroom?stage=junior-spring')
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].header['X-Jiuchen-Read-Only-Target'],'student:'+sid)
  assert.equal(h.requests[0].header.Authorization,'Bearer ro.synthetic')
  assert.equal(h.requests[0].method,'GET')
  view.clearReadOnlyContext();h.respond(0,{ok:true})
  await assert.rejects(read,/session_changed/)
  assert.equal(h.auth.getSavedAuthResult().user.role,'teacher')
})

test('read-only views are in a lazy package and do not expose editing or AI action buttons',()=>{
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
 const pack=app.subpackages.find(p=>p.root==='packages/read-only')
 assert.deepEqual(Array.from(pack.pages),['view/view'])
 const view=fs.readFileSync(path.join(root,'packages/read-only/view/view.wxml'),'utf8')
 const source=fs.readFileSync(path.join(root,'packages/read-only/view/view.ts'),'utf8')
 const teacher=fs.readFileSync(path.join(root,'pages/teacher-students/teacher-students.ts'),'utf8')
 const admin=fs.readFileSync(path.join(root,'pages/admin/admin.wxml'),'utf8')
 assert.match(view,/确认目标身份的只读权限/)
 assert.doesNotMatch(view,/学员空间镜像|mirror-tabs|student-tabbar/)
 assert.match(source,/switchTab/)
 assert.match(teacher,/packages\/read-only\/view\/view/)
 assert.match(admin,/只读切换/)
 assert.doesNotMatch(view, /bindtap="on(?:Save|RunAssessment|Pay|Upload|Approve|Reject)/)
 assert.doesNotMatch(source,/saveAuthResult\(|setApiSessionToken\(|request\([^)]*,\s*'POST'/)
 // WXML must never contain double-nested braces; these break real preview uploads.
 assert.doesNotMatch(view,/\{\{(?:(?!\}\})[\s\S])*\{\{/)
})

test('expired read token returns to the original session and target data never enters the growth cache',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 const view=h.load('utils/read-only-context'),target='10000000-0000-4000-8000-000000000001'
 view.setReadOnlyContext({kind:'student',id:target,role:'student',name:'合成学员',businessId:'JCS-SYNTHETIC',operatorUserId:id,readToken:'ro.synthetic',expiresAt:'2099-01-01'})
 let writes=0;h.wx.setStorage=()=>writes++
 const cache=h.load('utils/growth-profile-cache')
 assert.equal(await cache.getCachedGrowthProfileBootstrap(),null)
 await cache.saveGrowthProfileBootstrap({privateTarget:'must-not-cache'});assert.equal(writes,0)
 const read=h.load('utils/request').request('/me/profile')
 h.respond(0,{ok:false,error:'unauthorized'},401)
 await assert.rejects(read,/unauthorized/)
 assert.equal(view.isReadOnly(),false);assert.equal(h.auth.getSavedAuthResult().session.token,'test-session')
 const profile=h.page('pages/profile/profile')
 view.setReadOnlyContext({kind:'student',id:target,role:'student',name:'合成学员',businessId:'JCS-SYNTHETIC',operatorUserId:id,readToken:'ro.second',expiresAt:'2099-01-01'})
 profile.onExitReadOnly();assert.equal(view.isReadOnly(),false);assert.equal(h.navigations.at(-1).url,'/pages/index/index')
 assert.equal(h.auth.getSavedAuthResult().user.role,'admin')
})

test('growth record editor saves only confirmed facts and keeps a failed form for retry',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/growth-profile/growth-profile')
 page.data.ownerKey=`${id}::`
 page.data.recordFormOpen=true
 page.data.recordForm={type:'language',title:'英语六级',organization:'学校',role:'',startDate:'2026-06',endDate:'',description:'参加真实考试',result:'成绩待确认'}
 page.loadBootstrap=async()=>true
 const first=page.onSaveRecord()
 assert.equal(h.requests.length,1)
 assert.equal(h.requests[0].method,'POST')
 assert.ok(h.requests[0].url.endsWith('/me/growth-records'))
 assert.equal(h.requests[0].data.title,'英语六级')
 h.respond(0,{ok:false,error:'invalid_growth_record'},400)
 await first
 assert.equal(page.data.recordFormOpen,true)
 assert.equal(page.data.recordForm.title,'英语六级')
 assert.ok(page.data.recordError)

 const retry=page.onSaveRecord()
 assert.equal(h.requests.length,2)
 h.respond(1,{ok:true,record:{id:'growth-1',type:'language',title:'英语六级'}},201)
 await retry
 assert.equal(page.data.recordFormOpen,false)
 assert.equal(page.data.recordEditingId,'')

 page.data.records=[{id:'growth-1',type:'language',title:'英语六级',source:{type:'manual'},description:'原始内容'}]
 page.onEditRecord({currentTarget:{dataset:{id:'growth-1'}}})
 assert.equal(page.data.recordEditingId,'growth-1')
 page.data.recordForm.description='核对后的内容'
 const update=page.onSaveRecord()
 assert.equal(h.requests[2].method,'PUT')
 assert.ok(h.requests[2].url.endsWith('/me/growth-records/growth-1'))
 assert.equal(h.requests[2].data.description,'核对后的内容')
 h.respond(2,{ok:true,record:{id:'growth-1',type:'language',title:'英语六级'}},200)
 await update
 assert.equal(page.data.recordFormOpen,false)

 const view=h.load('utils/read-only-context')
 view.setReadOnlyContext({kind:'student',id:secondId,role:'student',name:'合成学员',businessId:'JCS-SYNTHETIC',operatorUserId:id,readToken:'ro.synthetic',expiresAt:'2099-01-01'})
 page.data.recordFormOpen=true
 await page.onSaveRecord()
 assert.equal(h.requests.length,3,'read-only view cannot submit a growth record')
})

test('growth profile discards an in-flight response after the account changes',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/growth-profile/growth-profile')
 page.data.ownerKey=`${id}::`
 const loading=page.loadBootstrap(true)
 assert.equal(h.requests.length,1)
 h.auth.saveAuthResult(authFixture('student',secondId,'other-session'))
 h.respond(0,{ok:true,revision:'old-user-revision',growthSchemaReady:true,assessmentSchemaReady:true,
   profile:{schemaVersion:'growth-profile-v1',identity:{displayName:'旧用户'},records:[]},
   resumeProjections:{general:null,technical:null,academic:null},
   applicationProjection:{fields:[]},pendingAssessmentImport:null})
 assert.equal(await loading,false)
 assert.equal(page.data.revision,'')
 assert.equal(page.data.profile.identity.displayName,null)
 page.data.profile.identity.displayName='旧缓存'
 page.data.recordSaving=true
 page.onShow()
 assert.equal(page.data.profile.identity.displayName,null)
 assert.equal(page.data.recordSaving,false)
})

test('growth profile retry clears an old error and ignores repeated taps while loading',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/growth-profile/growth-profile')
 page.setData({ownerKey:`${id}::`,loading:false,error:'先前读取失败',records:[{id:'saved-record'}]})
 page.onRetryLoad();page.onRetryLoad()
 assert.equal(h.requests.length,1)
 assert.equal(page.data.error,'')
 assert.equal(page.data.loading,false,'existing records remain visible')
 assert.equal(page.data.refreshing,true)
 h.respond(0,{ok:false,error:'database_unavailable'},503)
 await settle()
 assert.equal(page.data.refreshing,false)

 page.setData({records:[],error:'先前读取失败'})
 page.onRetryLoad();page.onRetryLoad()
 assert.equal(h.requests.length,2)
 assert.equal(page.data.loading,true,'empty history shows a loading state')
 h.respond(1,{ok:false,error:'database_unavailable'},503)
 await settle()
 assert.equal(page.data.loading,false)
 assert.ok(page.data.error)
})

test('silent assessment history refresh keeps loaded rows visible on failure',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/assessment-history/assessment-history')
 page.setData({loading:false,loadError:'',assessments:[{id:'running-assessment',status:'running'}]})
 const refresh=page.loadAssessments(true)
 h.respond(0,{ok:false,error:'database_unavailable'},503)
 await refresh
 assert.equal(page.data.assessments.length,1)
 assert.equal(page.data.loadError,'')
 assert.equal(page.data.loading,false)

 page.setData({assessments:[]})
 const first=page.loadAssessments(true)
 h.respond(1,{ok:false,error:'database_unavailable'},503)
 await first
 assert.ok(page.data.loadError)
 assert.match(fs.readFileSync(path.join(root,'pages/assessment-history/assessment-history.wxml'),'utf8'),/onRetryLoad/)
})

test('admin checkout copy follows live server state and JC000 platform restriction',()=>{
 const admin=fs.readFileSync(path.join(root,'pages/admin/admin.wxml'),'utf8')
 const source=fs.readFileSync(path.join(root,'pages/admin/admin.ts'),'utf8')
 assert.match(admin,/checkoutStatusLabel/)
 assert.match(source,/getCommercialMeta\(\)/)
 assert.match(source,/微信虚拟支付配置已就绪/)
 assert.match(source,/微信虚拟支付配置未就绪/)
 assert.doesNotMatch(source,/真实微信支付已开放|真实微信支付仍关闭/)
 assert.match(admin,/JC000 · \{\{planPriceLabels\.JC000\}\}（iOS 不可购买）/)
 assert.doesNotMatch(admin,/JC000 内测道具|默认隐藏|购买是否开放请以当前商品页状态为准/)
})

test('growth cache never crosses accounts that reused the same business number',async()=>{
 const h=harness(),cache=h.load('utils/growth-profile-cache')
 const first=authFixture('student',id,'session-one')
 first.businessIdentity={businessId:'JCS-REUSED',type:'student',status:'claimed'}
 h.auth.saveAuthResult(first)
 await cache.saveGrowthProfileBootstrap({revision:'first-account-only'})
 const second=authFixture('student',secondId,'session-two')
 second.businessIdentity={businessId:'JCS-REUSED',type:'student',status:'claimed'}
 h.auth.saveAuthResult(second)
 assert.equal(await cache.getCachedGrowthProfileBootstrap(),null)
})

test('position page shows profile read failure and offers a safe retry',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/position/position')
 page.initializePosition()
 assert.equal(h.requests.length,1)
 h.respond(0,{ok:false,error:'database_unavailable'},503)
 await settle()
 assert.ok(page.data.profileError)
 assert.equal(page.data.profileLoading,false)
 page.onRetryProfile()
 assert.equal(h.requests.length,2)
 h.respond(1,{ok:true,profile:{university:'合成大学',major:'数学'}})
 await settle()
 assert.equal(page.data.profileError,'')
 assert.equal(page.data.profileForm.university,'合成大学')
 assert.match(fs.readFileSync(path.join(root,'pages/position/position.wxml'),'utf8'),/view-slot="mine"/)
})

test('every registered native page keeps its files and WXML handlers',()=>{
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
 const routes=[...app.pages,...app.subpackages.flatMap(pack=>pack.pages.map(page=>`${pack.root}/${page}`))]
 for(const route of routes){
   for(const ext of ['ts','wxml','wxss','json']) assert.ok(fs.existsSync(path.join(root,`${route}.${ext}`)),`${route}.${ext}`)
   const wxml=fs.readFileSync(path.join(root,`${route}.wxml`),'utf8')
   const handlers=[...wxml.matchAll(/(?:bind|catch)(?:tap|input|change|error|confirm|blur|focus|longpress)="([A-Za-z_]\w*)"/g)]
   if(!handlers.length) continue
   const h=harness();let page
   try { page=h.page(route) } catch(error) { throw new Error(`${route}: ${error.message}`) }
   for(const match of handlers){
     assert.equal(typeof page[match[1]],'function',`${route}: ${match[1]}`)
   }
 }
 for(const component of Object.values(app.usingComponents)){
   assert.ok(fs.existsSync(path.join(root,`${component}.wxml`.replace(/^[/\\]/,''))),component)
 }
})

test('redesigned pages keep every native WXML event bound to a page method',()=>{
 const pages=['admin','assessment-form','assessment-history','assessment-result','classroom',
   'growth-profile','index','library','login','news','news-detail','profile','profile-edit','teacher-students']
 for(const name of pages){
   const h=harness(),page=h.page(`pages/${name}/${name}`)
   const wxml=fs.readFileSync(path.join(root,`pages/${name}/${name}.wxml`),'utf8')
   for(const match of wxml.matchAll(/(?:bind|catch)(?:tap|input|change|error|confirm|blur|focus|longpress)="([A-Za-z_]\w*)"/g)){
     assert.equal(typeof page[match[1]],'function',`${name}: ${match[1]}`)
   }
 }
})

test('admin identity roster uses protected canonical projection without unrelated news/analytics APIs',async()=>{
 const h=harness()
 h.auth.saveAuthResult(authFixture('admin'))
 const admin=h.page('pages/admin/admin')
 admin.initializeAdmin({section:'admin-readonly'})
 assert.equal(h.requests.length,1)
 assert.ok(h.requests[0].url.includes('/me/admin/read-only-directory'))
 h.respond(0,{ok:true,students:[{id:'unclaimed',name:'未认领学员',canView:false}],teachers:[],isolatedUnclaimedSeedCount:21})
 await new Promise(resolve=>setImmediate(resolve))
 admin.onReadOnlyStudent({currentTarget:{dataset:{id:'unclaimed'}}})
 assert.equal(h.navigations.length,0)
 assert.ok(h.requests.every(r=>!r.url.includes('/me/admin/news')))
})
test('student homepage preserves action routes and shows real daily states',()=>{
 const home=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 const ts=fs.readFileSync(path.join(root,'pages/index/index.ts'),'utf8')
 assert.match(home,/进入我的规划/)
 assert.match(home,/AI 保研评估/)
 assert.match(home,/bindtap="onAssessmentEntry"/)
 assert.match(home,/今日课表/)
 assert.match(home,/本周完整课表/)
 assert.match(home,/我的倒数日/)
 assert.match(home,/近期任务/)
 assert.match(home,/阶段规划/)
 assert.match(ts,/onAssessmentEntry\(\)/)
 assert.match(ts,/onOpenFullWeekSchedule\(\)/)
 assert.match(home,/当天没有匹配课程/)
 assert.match(ts,/plan\.id \? '已保存'/)
 assert.match(ts,/getLatestScheduleImport\(stageCode\)/)
 assert.match(ts,/weekdayScheduleView\(this\.homeSchedule, this\.data\.scheduleDay\)/)
  assert.match(ts,/getMyClassroom\(resolution\?\.stage/)
 const css=fs.readFileSync(path.join(root,'pages/index/index.wxss'),'utf8')
 assert.match(css,/\.home-card/)
})
test('unbound school consultation copies the correct school and identifies missing binding',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 let copied='',opened=null
 h.wx.setClipboardData=opts=>{copied=opts.data;opts.success?.()}
 h.wx.openCustomerServiceChat=opts=>{opened=opts}
 const p=h.page('packages/schools/detail/detail');p.onLoad({id:'s015'})
 const flow=p.onConsultSchool()
 h.respond(0,{ok:true,user:authFixture('admin').user,businessIdentity:null})
 await settle()
 assert.match(copied,/学校：复旦大学/)
 assert.match(copied,/学生：未认领/)
 assert.equal(opened,null)
 assert.equal(p.data.consultBusy,true)
 h.modals[0].success({confirm:true});await flow
 assert.equal(opened.showMessageCard,true)
 assert.equal(opened.sendMessagePath,'/pages/index/index')
 assert.equal(p.data.consultBusy,false)
})
test('school inquiry stops when identity validation fails',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('teacher'))
 let opened=false,copied=false;h.wx.openCustomerServiceChat=()=>{opened=true};h.wx.setClipboardData=()=>{copied=true}
 const p=h.page('packages/schools/detail/detail');p.onLoad({id:'s015'})
 const flow=p.onConsultSchool();h.respond(0,{error:'unauthorized'},401);await flow
 assert.equal(opened,false);assert.equal(copied,false)
})
test('student school consultation copies the requested stage and major after authenticating without a classroom fetch',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 let copied='',opened=null;h.wx.setClipboardData=opts=>{copied=opts.data;opts.success?.()};h.wx.openCustomerServiceChat=opts=>{opened=opts}
 const p=h.page('packages/schools/detail/detail');p.onLoad({id:'s009'})
 const flow=p.onConsultSchool()
 assert.equal(h.requests.length,1);assert.match(h.requests[0].url,/auth\/me/)
 h.respond(0,{ok:true,user:authFixture('student').user,businessIdentity:{businessId:'JCS-TEST-0001',status:'claimed',type:'student'}})
 await settle();assert.equal(h.requests.length,2);assert.match(h.requests[1].url,/me\/profile/)
 h.respond(1,{ok:true,profile:{university:'测试大学',major:'测试专业',currentGrade:'大四',enrollmentYear:2022}})
 await settle()
 for(const text of ['学校：南开大学','学校阶段：大四','专业：测试专业','用户ID：JCS-TEST-0001','咨询问题：请填写'])assert.ok(copied.includes(text),text)
 assert.ok(!copied.includes('入学年份：2022'))
 assert.doesNotMatch(copied,/test-session|undefined|null/)
 h.modals[0].success({confirm:true});await flow;assert.ok(opened)
})
test('school consultation never copies a profile response after switching account',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 let copied=false;h.wx.setClipboardData=()=>{copied=true}
 const p=h.page('packages/schools/detail/detail');p.onLoad({id:'s009'})
 const flow=p.onConsultSchool();h.respond(0,{ok:true,user:authFixture().user,businessIdentity:{businessId:'JCS-TEST',status:'claimed',type:'student'}})
 await settle();h.auth.saveAuthResult(authFixture('student',secondId,'second-session'))
 h.respond(1,{ok:true,profile:{university:'旧账号大学'}});await flow;assert.equal(copied,false)
})

test('school map updates preview and navigation while honoring primary campus',()=>{
 const h=harness(),p=h.page('packages/schools/detail/detail')
 p.onLoad({id:'s015'})
 assert.match(p.data.activeCampus.campus,/邯郸/)
 const old=p.data.activeCampus.longitude
 const z=p.data.campusOptions.findIndex(x=>x.campus==='张江校区')
 assert.ok(z>=0)
 p.onSelectCampus({currentTarget:{dataset:{index:z}}})
 assert.equal(p.data.activeCampus.campus,'张江校区')
 assert.notEqual(p.data.activeCampus.longitude,old)
 assert.equal(p.data.mapMarkers[0].longitude,p.data.activeCampus.longitude)
 let location=null;h.wx.openLocation=o=>{location=o}
 p.onOpenMap()
 assert.equal(location.longitude,p.data.activeCampus.longitude)
 p.onLoad({id:'s009'})
 assert.match(p.data.activeCampus.campus,/八里台/)
})

test('administrator browse bottom tab queries roster immediately without nested management page',async()=>{
 const h=harness(),c=h.component('role-shell',{kind:'admin',viewSlot:'plan',phase:'ready'})
 c.observers['viewSlot, kind, phase'].call(c,'plan','admin','ready')
 assert.equal(h.requests.length,1)
 assert.ok(h.requests.every(x=>x.method==='GET'))
 h.respond(0,{ok:true,students:[{id, name:'学生甲',university:'中南大学',major:'能动',canView:true}],teachers:[{id:secondId,name:'老师乙',title:'顾问',status:'active',canView:true}],isolatedUnclaimedSeedCount:21})
 await settle()
 assert.equal(c.data.displayedStudents.length,1)
 assert.equal(c.data.displayedTeachers.length,1)
 c.onBrowseStudent({currentTarget:{dataset:{id}}})
 assert.match(h.navigations[0].url,/packages\/read-only\/view\/view\?kind=student/)
 c.onBrowseTeacher({currentTarget:{dataset:{id:secondId}}})
 assert.match(h.navigations[1].url,/kind=teacher/)
})

test('home keeps profile completion accessible without displacing the plan CTA',()=>{
 const source=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 const page=fs.readFileSync(path.join(root,'pages/index/index.ts'),'utf8')
 assert.match(source,/wx:if="\{\{!assessmentReady && !readOnly\}\}".*bindtap="onCompleteProfile"/)
 assert.match(source,/只读模式 · 无编辑和评估权限/)
  assert.match(fs.readFileSync(path.join(root,'pages/classroom/classroom.wxml'),'utf8'),/地点：\{\{course.location \|\| '暂无'\}\}/)
 assert.match(page,/onCompleteProfile\(\)/)
})
test('home shortcuts retain core actions without a duplicate countdown tile',()=>{
 const source=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 for(const [title,handler] of [['AI 保研评估','onAssessmentEntry'],['今日课表','onOpenFullWeekSchedule'],['我的倒数日','onCountdownToggle'],['近期任务','onUpcomingTask'],['阶段规划','onPlanning']]) {
  assert.ok(source.includes(title),`${title} entry remains visible`)
  assert.ok(source.includes(`bindtap="${handler}"`),`${title} keeps its working action`)
 }
 assert.doesNotMatch(source,/action-countdown/)
})

test('Today places countdown display and management between schedule and stage plans',()=>{
 const source=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 const modules=['home-schedule home-card','home-card countdown-summary','home-card countdown-panel','home-card upcoming-tasks','home-plan home-card']
 const positions=modules.map(name=>source.indexOf(`class="${name}"`))
 assert.ok(positions.every(p=>p>=0))
 assert.ok(positions.every((p,i)=>i===0||p>positions[i-1]),'module order must match the requested reading flow')
 assert.equal((source.match(/class="home-card countdown-summary"/g)||[]).length,1)
 const summary=source.slice(positions[1],positions[2]),panel=source.slice(positions[2],positions[3])
 assert.match(summary,/bindtap="onCountdownToggle"/)
 for(const handler of ['onCountdownToggle','onCountdownEdit','onCountdownDelete','onCountdownSave','onCountdownCancelEdit'])assert.ok(panel.includes(handler))
 const css=fs.readFileSync(path.join(root,'pages/index/index.wxss'),'utf8')
 assert.match(css,/\.countdown-panel/)
})

test('upcoming tasks distinguish an empty result, permission failure and obsolete backend', async () => {
 const h=harness();h.auth.saveAuthResult(authFixture('student'));const page=h.page('pages/index/index')
 page.currentHomeStudentId=id;page.homeEpoch=1
 let call=page.loadUpcomingTasks();await settle();h.respond(0,{ok:true,tasks:[]});await call
 assert.equal(page.data.upcomingError,'');assert.equal(page.data.upcomingLoading,false);assert.equal(page.data.upcomingTasks.length,0)
 call=page.loadUpcomingTasks();await settle();h.respond(1,{error:'student_tasks_forbidden'},403);await call
 assert.match(page.data.upcomingError,/身份/)
 call=page.loadUpcomingTasks();await settle();h.respond(2,{message:'Route GET:/me/classroom/upcoming-tasks not found'},404);await call
 assert.match(page.data.upcomingError,/尚未支持/)
 call=page.loadUpcomingTasks();await settle();h.respond(3,{ok:true,tasks:[{id:secondId,name:'任务',dueDate:'2026-10-31',status:'pending',stageCode:'junior-fall',type:'research',planTitle:'科研计划'}]});await call
 assert.equal(page.data.upcomingTasks[0].typeLabel,'科研')
 page.data.shellPhase='ready';page.onUpcomingTask({currentTarget:{dataset:{id:secondId}}})
 assert.ok(h.navigations.some(item=>item.url.includes('stage=junior-fall')&&item.url.includes('type=research')&&item.url.includes('taskId='+secondId)))
})

test('countdown management still scrolls, collapses and enforces eight valid dates after relocation',()=>{
 const h=harness(),page=h.page('pages/index/index'),scrolls=[]
 page.setData=function(data,done){Object.assign(this.data,data);done?.()}
 h.wx.pageScrollTo=o=>scrolls.push(o.selector)
 const key='jiuchen-countdowns-v1:'+id
 h.storage.set(key,Array.from({length:8},(_,i)=>({id:String(i),title:'合成目标'+i,date:'2099-12-31'})))
 page.loadCountdowns(id);page.onCountdownToggle()
 assert.equal(page.data.countdownOpen,true);assert.equal(scrolls.at(-1),'.countdown-panel')
 page.onCountdownTitleInput({detail:{value:'第九条'}});page.onCountdownDateChange({detail:{value:'2099-12-31'}});page.onCountdownSave()
 assert.equal(h.storage.get(key).length,8)
 page.onCountdownEdit({currentTarget:{dataset:{id:'0'}}});assert.equal(scrolls.at(-1),'.countdown-panel')
 page.onCountdownDateChange({detail:{value:'2026-02-30'}});page.onCountdownSave()
 assert.equal(h.storage.get(key)[0].date,'2099-12-31','invalid date cannot overwrite the persisted entry')
 page.onCountdownDateChange({detail:{value:'2099-11-30'}});page.onCountdownSave()
 assert.equal(h.storage.get(key)[0].date,'2099-11-30');assert.equal(h.storage.get(key).length,8)
 page.onCountdownToggle();assert.equal(page.data.countdownOpen,true)
 page.onCountdownToggle();assert.equal(page.data.countdownOpen,false)
 assert.equal(h.requests.length,0,'countdown management remains entirely on device')
})

test('today artwork references the compatible PNG assets',()=>{
 const source=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 const assets=['banners/today-campus-hero.png','icons/ai-assessment.png','icons/calendar.png','icons/clock.png']
 for(const asset of assets){
  const resource='/assets/jiuchen-visual-v1/'+asset
  assert.ok(source.includes(`src="${resource}"`),`${asset} must be referenced from Today`)
  const bytes=fs.readFileSync(path.join(root,resource.slice(1)))
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  const width=bytes.readUInt32BE(16), height=bytes.readUInt32BE(20)
  assert.ok(width>0 && height>0,`${asset} has a decodable PNG header`)
 }
 assert.ok((source.match(/\/assets\/jiuchen-visual-v1\//g)||[]).length>=assets.length)
})

test('four primary views keep their supplied artwork and real-data entry order',()=>{
 const pages={index:'today-campus-hero',classroom:'semester-books-banner',news:'school-library-hero',profile:'profile-calm-campus'}
 for(const [page,banner] of Object.entries(pages)){
  const source=fs.readFileSync(path.join(root,'pages',page,page+'.wxml'),'utf8')
  const asset=`/assets/jiuchen-visual-v1/banners/${banner}.png`
  assert.ok(source.includes(asset),`${page} must reference its banner`)
  assert.equal(fs.readFileSync(path.join(root,asset.slice(1))).subarray(0,8).toString('hex'),'89504e470d0a1a0a')
 }
 const news=fs.readFileSync(path.join(root,'pages/news/news.wxml'),'utf8')
 assert.ok(news.indexOf('class="article-list"')<news.indexOf('class="news-extra"'))
 const mine=fs.readFileSync(path.join(root,'pages/profile/profile.wxml'),'utf8')
 assert.ok(mine.indexOf('class="menu-list primary-menus"')<mine.indexOf('identities.length'))
 const css=fs.readFileSync(path.join(root,'pages/profile/profile.wxss'),'utf8')
 assert.match(css,/\.primary-menus\{[^}]*flex-direction:row[^}]*width:100%/)
})

test('news search filters real loaded articles together with category selection',()=>{
 const h=harness(), page=h.page('pages/news/news')
 const cards=[{id:'a',title:'科研项目',summary:'测试',sourceLabel:'来源',tags:['科研'],rawTags:['科研'],coverFailed:false},{id:'b',title:'竞赛通知',summary:'测试',sourceLabel:'来源',tags:['竞赛'],rawTags:['竞赛'],coverFailed:false}]
 page.setData({allArticles:cards,categories:['科研','竞赛'],selectedTags:[],currentSection:'全部'})
 page.onSearchInput({detail:{value:'科研'}});assert.equal(page.data.featured.id,'a');assert.equal(page.data.articles.length,0)
 page.onFilterCheckboxChange({detail:{value:['竞赛']}});assert.equal(page.data.featured.id,'')
 page.onSearchInput({detail:{value:''}});assert.equal(page.data.featured.id,'b')
})

test('numeric news labels remain traceable without becoming bare category names',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/news/news')
 const pending=page.loadNews()
 h.respond(0,{ok:true,posts:[{id:'a',title:'真实文章',summary:'',source:'manual',publishedAt:null,tags:['3','竞赛'],coverUrl:null}]})
 await pending
 assert.ok(page.data.categories.includes('分类待核实'));assert.equal(page.data.categories.includes('3'),false)
 assert.match(page.data.featured.rawTagNote,/未核实分类 3/);assert.equal(page.data.sections[0],'最新');assert.equal(page.data.sections[1],'全部')
 assert.ok(page.data.sections.includes('竞赛'))
 page.onSectionTap({currentTarget:{dataset:{section:'竞赛'}}});assert.equal(page.data.featured.id,'a')
})

test('planning plan cards open details directly without redundant category jump tabs',()=>{
  const h=harness(), page=h.page('pages/classroom/classroom')
  const html=fs.readFileSync(path.join(root,'pages/classroom/classroom.wxml'),'utf8')
  page.setData({currentStageCode:'junior-fall',plans:[{type:'research',title:'科研规划',revisionStatus:'approved',items:[{name:'项目',status:'pending'}]}]})
  page.onPlanTap({currentTarget:{dataset:{type:'research'}}})
  assert.equal(h.navigations.length,0,'the selected plan opens in place')
  assert.equal(page.data.inlinePlanDraft.type,'research')
  assert.equal(page.data.inlinePlanDraft.stageCode,'junior-fall')
  assert.equal(page.data.inlinePlanDraft.items[0].name,'项目')
  assert.doesNotMatch(html,/class="plan-tabs"/)
  assert.match(html,/class="semester-rail" scroll-x/)
  assert.match(html,/class="plan-action-label"/)
  assert.doesNotMatch(html,/class="plan-tabs"/)
  assert.match(html,/readOnly \? '查看' \+ item\.title/)
  assert.match(html,/item\.revisionStatus === 'none' \? '创建' \+ item\.title/)
})

test('PKU media/map are real sourced assets and consultation uses the shared chat entry',()=>{
 const data=fs.readFileSync(path.join(root,'packages/schools/data.ts'),'utf8')
 const wxml=fs.readFileSync(path.join(root,'packages/schools/detail/detail.wxml'),'utf8')
 const service=fs.readFileSync(path.join(root,'utils/customer-service.ts'),'utf8')
 assert.match(data,/"北京大学": \{/)
 assert.match(data,/Weiming_Lake_of_Peking_University_in_spring_03\.jpg/)
 assert.match(data,/39\.99307/)
 assert.match(data,/116\.315282/)
 assert.match(data,/CC BY-SA 4\.0/)
 assert.match(wxml,/onPreviewPhoto/)
 assert.match(wxml,/mapMarkers/)
 assert.match(service,/openCustomerServiceChat/)
 assert.match(service,/showMessageCard:true/)
})

test('customer service identifies the actual server-verified role without auto-sending',async()=>{
 const h=harness()
 h.auth.saveAuthResult(authFixture('admin'))
 h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 let opened=null, copied=null
 h.wx.openCustomerServiceChat=options=>{opened=options}
 h.wx.setClipboardData=options=>{copied=options.data;options.success?.()}
 const page=h.page('pages/profile/profile')
 page.onCustomerServiceTap()
 assert.equal(h.requests.length,1)
 assert.match(h.requests[0].url,/\/auth\/me/)
 assert.equal(opened,null)
 h.respond(0,{ok:true,user:{...authFixture('admin').user,displayName:'测试管理员'},
   businessIdentity:{businessId:'JCA-ABCD-1234',type:'admin',status:'claimed'}})
 await settle()
 assert.equal(h.modals.length,1)
 assert.match(h.modals[0].content,/管理员/)
 assert.match(h.modals[0].content,/JCA-ABCD-1234/)
 assert.equal(opened,null,'no customer-service card may be sent before user consent')
 h.modals[0].success({confirm:true})
 assert.match(copied,/当前身份：管理员/)
 assert.match(copied,/联系人：测试管理员/)
 assert.match(copied,/九辰内部编号：JCA-ABCD-1234/)
 assert.equal(opened,null,'chat opens on the second explicit user click')
 h.modals[1].success({confirm:true})
 assert.equal(opened.showMessageCard,true)
 assert.equal(opened.sendMessagePath,'/pages/index/index')
 assert.match(opened.sendMessageTitle,/测试管理员/)
})
test('customer-service identity never claims server verification when revalidation fails',async()=>{
 const h=harness()
 h.auth.saveAuthResult(authFixture('teacher'))
 h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 let opened=false;h.wx.openCustomerServiceChat=()=>{opened=true}
 const page=h.page('pages/profile/profile');page.onCustomerServiceTap()
 h.respond(0,{error:'unauthorized'},401)
 await settle()
 assert.equal(opened,false)
 assert.match(h.modals[0].content,/本地缓存/)
})
test('administrator identity actions stay accessible on demand, and workbench keeps full-width view rows',()=>{
 const p=fs.readFileSync(path.join(root,'pages/profile/profile.wxml'),'utf8')
 const w=fs.readFileSync(path.join(root,'components/role-shell/role-shell.wxml'),'utf8')
 const css=fs.readFileSync(path.join(root,'components/role-shell/role-shell.wxss'),'utf8')
 assert.match(p,/class="identity-person"/)
 assert.match(p,/class="identity-control identity-primary"/)
 assert.match(p,/identity-settings-toggle/)
 assert.match(p,/class="identity-copy-inline" bindtap="onCopyIdentity"/)
 assert.match(p,/bindtap="onSwitchIdentity"/)
 assert.match(p,/menu-teacher-service/)
 assert.match(p,/bindtap="onMyTeacher"/)
 assert.doesNotMatch(p,/class="copy-code"/)
 assert.match(w,/class="admin-action.*" data-key/)
 assert.match(css,/\.admin-action\{[^}]*width:100%/)
 assert.match(css,/\.admin-action-main\{[^}]*flex:1 1 0/)
})

test('guest consultation stays available but cannot claim an authenticated staff role',()=>{
 const h=harness();h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 let opened=null;h.wx.openCustomerServiceChat=options=>{opened=options}
 const p=h.page('pages/profile/profile')
 p.onCustomerServiceTap()
 assert.equal(h.requests.length,0)
 assert.match(h.modals[0].content,/未登录游客/)
 assert.equal(opened,null)
 h.modals[0].success({confirm:true})
 assert.equal(opened.showMessageCard,true)
})

test('customer service keeps mine mounted and sends a card targeting a public page',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 h.runtimeConfig.wechatCustomerService={corpId:'test-corp',url:'https://test.invalid/kefu'}
 h.wx.setClipboardData=o=>o.success()
 let opened;h.wx.openCustomerServiceChat=o=>{opened=o}
 const p=h.page('pages/profile/profile');p.onShow()
 h.respond(0,{ok:true,user:authFixture('admin').user,businessIdentity:null})
 await settle()
 assert.equal(p.data.shellPhase,'ready')
 p.setData({favoritesVisible:true,favorites:[{postId:'saved'}]})
 p.onCustomerServiceTap()
 assert.equal(p.data.shellPhase,'ready')
 assert.equal(p.data.favoritesVisible,true)
 h.respond(h.requests.length-1,{ok:true,user:authFixture('admin').user,businessIdentity:null})
 await settle()
 assert.equal(p.data.shellPhase,'ready')
 h.modals[0].success({confirm:true})
 assert.equal(opened,undefined)
 h.modals[1].success({confirm:true})
 assert.equal(opened.showMessageCard,true)
 assert.equal(opened.sendMessagePath,'/pages/index/index')
 h.wx.getAccountInfoSync=()=>({miniProgram:{envVersion:'release'}})
 h.load('utils/customer-service').openWechatCustomerService({title:'已发布入口',path:'/pages/index/index'})
 assert.equal(opened.showMessageCard,true)
 assert.equal(opened.sendMessagePath,'/pages/index/index')
})

test('news stays native while saved originals open at WeChat and retain a native reader action',()=>{
 const h=harness(),favorite={postId:id,articleUrl:'https://mp.weixin.qq.com/s/bad',title:'测试'}
 let original='';h.wx.openOfficialAccountArticle=o=>{original=o.url}
 const news=h.page('pages/news/news');news.setData({favorites:[favorite]})
 news.onFavoriteTap({currentTarget:{dataset:{id}}})
 assert.equal(original,favorite.articleUrl,'saved original opens through the WeChat article adapter')
 const mine=h.page('pages/profile/profile');mine.setData({favorites:[favorite]})
 mine.onFavoriteOpen({currentTarget:{dataset:{id}}})
 assert.equal(original,favorite.articleUrl)
 mine.onFavoriteReader({currentTarget:{dataset:{id}}})
 assert.equal(h.navigations.at(-1).url,`/pages/news-detail/news-detail?id=${id}`)
})

test('cancel favorite reports the server error and succeeds on a subsequent attempt',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture())
 const p=h.page('pages/news-detail/news-detail')
 p.setData({post:{id,favoritesEnabled:true},favoritesReady:true,favorited:true})
 const failed=p.onToggleFavorite()
 assert.equal(h.requests[0].method,'POST')
 assert.match(h.requests[0].url,/\/remove$/)
 h.respond(0,{error:'service_unavailable'},503);await failed
 assert.match(p.data.favoriteError,/503\/service_unavailable/)
 assert.equal(p.data.favorited,true)
 const retried=p.onToggleFavorite();h.respond(1,{ok:true});await retried
 assert.equal(p.data.favorited,false)
 assert.equal(p.data.favoriteError,'')
})

test('administrator can preview unclassified news from the management list',()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 const page=h.page('pages/admin/admin');page.setData({posts:[{id}]})
 page.onPreviewNews({currentTarget:{dataset:{id}}})
 assert.equal(h.navigations.at(-1).url,`/pages/news-detail/news-detail?id=${id}`)
 const wxml=fs.readFileSync(path.join(root,'pages/admin/admin.wxml'),'utf8')
 assert.match(wxml,/bindtap="onPreviewNews">预览正文/)
})

test('administrator news tab opens the reading list after server role validation',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('admin'))
 const page=h.page('pages/news/news');page.onShow()
 h.respond(0,{ok:true,user:authFixture('admin').user,businessIdentity:null})
 await settle()
 assert.equal(page.data.shellKind,'admin')
 assert.equal(page.data.showReferenceNews,true)
 assert.match(h.requests[1].url,/\/news$/)
})

test('customer-service failure shows the platform error and one click retry',()=>{
 const h=harness();h.runtimeConfig.wechatCustomerService={corpId:'corp',url:'https://test.invalid/kefu'}
 const attempts=[];h.wx.openCustomerServiceChat=o=>attempts.push(o)
 h.load('utils/customer-service').openWechatCustomerService()
 attempts[0].fail({errMsg:'openCustomerServiceChat:fail -1001'})
 assert.match(h.modals[0].content,/-1001/)
 h.modals[0].success({confirm:true})
 assert.equal(attempts.length,2)
 attempts[1].fail({errMsg:'network unavailable'})
 assert.equal(h.modals[1].showCancel,false)
})

test('saved official link opens in a runtime without URL and falls back to copy when unavailable',()=>{
 const h=harness();let opened, copied, toast
 h.wx.showToast=o=>{toast=o.title}
 h.wx.openOfficialAccountArticle=o=>{opened=o.url}
 h.wx.setClipboardData=o=>{copied=o.data;o.success()}
 const {openOfficialArticle}=h.load('utils/official-article')
 const url='https://mp.weixin.qq.com/s/ul2gk6Xo1TKi_PXvgRpqBA'
 openOfficialArticle(url)
 assert.equal(opened,url)
 delete h.wx.openOfficialAccountArticle
 openOfficialArticle(url)
 assert.equal(copied,url)
 assert.match(h.modals[0].content,/粘贴链接/)
 openOfficialArticle('https://example.invalid/s/a')
 assert.match(toast,/不是可验证/)
})

test('product list and detail use the same verified customer-service entry',async()=>{
 for(const route of ['pages/products/products','pages/product-detail/product-detail']){
  const h=harness();h.auth.saveAuthResult(authFixture('student'))
  const p=h.page(route)
  p.onCustomerServiceTap()
  assert.equal(h.requests.length,1)
  assert.match(h.requests[0].url,/\/auth\/me/)
  h.respond(0,{ok:true,user:authFixture('student').user,businessIdentity:null})
  await settle()
  assert.match(h.requests[1].url,/\/me\/profile$/)
  h.respond(1,{ok:true,profile:{university:'中南大学',major:'计算机',currentGrade:'大二',enrollmentYear:2024,gpaText:null,rankText:null}})
  await settle()
  assert.match(h.modals[0].content,/服务方案咨询/)
 }
})

test('student consultation reviews the server name and academic fields before sending a short card',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 h.runtimeConfig.wechatCustomerService={corpId:'corp',url:'https://test.invalid/kefu'}
 let copied='',opened;h.wx.setClipboardData=o=>{copied=o.data;o.success()};h.wx.openCustomerServiceChat=o=>{opened=o}
 h.page('pages/profile/profile').onCustomerServiceTap()
 h.respond(0,{ok:true,user:{...authFixture('student').user,displayName:'李同学'},businessIdentity:{businessId:'JCS-ABCD-1234',status:'claimed',type:'student'}})
 await settle()
 assert.match(h.requests[1].url,/\/me\/profile$/)
 h.respond(1,{ok:true,profile:{university:'中南大学',major:'人工智能',currentGrade:'大二',enrollmentYear:2024,gpaText:'3.8',rankText:'10/100'}})
 await settle()
 assert.match(h.modals[0].content,/联系人：李同学/)
 assert.match(h.modals[0].content,/本科院校：中南大学/)
 assert.match(h.modals[0].content,/绩点\/均分：3.8/)
 h.modals[0].success({confirm:true})
 assert.match(copied,/专业方向：人工智能/)
 assert.equal(opened,undefined)
 h.modals[1].success({confirm:true})
 assert.equal(opened.showMessageCard,true)
 assert.equal(opened.sendMessagePath,'/pages/index/index')
 assert.match(opened.sendMessageTitle,/李同学/)
})

test('the student can save their own name and refresh server identity',async()=>{
 const h=harness();h.auth.saveAuthResult(authFixture('student'))
 const page=h.page('pages/profile-edit/profile-edit')
 page.setData({nameInput:'李同学'})
 const flow=page.onSaveName()
 assert.equal(h.requests[0].method,'PUT')
 assert.match(h.requests[0].url,/\/me\/display-name$/)
 h.respond(0,{ok:true,displayName:'李同学'})
 await settle()
 assert.match(h.requests[1].url,/\/auth\/me$/)
 h.respond(1,{ok:true,user:{...authFixture('student').user,displayName:'李同学'},businessIdentity:null})
 await flow
 assert.equal(h.auth.getSavedAuthResult().user.displayName,'李同学')
})

test('home countdown is isolated by authenticated identity and saved only on device',()=>{
 const index=fs.readFileSync(path.join(root,'pages/index/index.ts'),'utf8')
 const template=fs.readFileSync(path.join(root,'pages/index/index.wxml'),'utf8')
 assert.match(index,/COUNTDOWN_PREFIX \+ this\.countdownOwner/)
 assert.match(index,/this\.loadCountdowns\(studentId\)/)
 assert.match(index,/pageScrollTo\(\{selector:'\.countdown-panel',duration:220/)
 assert.match(index,/wx\.setStorageSync\(this\.countdownKey\(\),entries\)/)
 assert.match(template,/bindtap="onCountdownSave"/)
 assert.match(template,/bindtap="onCountdownDelete"/)
 assert.match(template,/仅保存在本机当前学员账号/)
})
test('countdown opens, saves and deletes locally without crossing identities',()=>{
 const h=harness(), page=h.page('pages/index/index'); let scrolled=''
 page.setData=function(data,done){Object.assign(this.data,data);if(done)done()}
 h.wx.pageScrollTo=options=>{scrolled=options.selector}
 page.loadCountdowns('student-a');page.onCountdownToggle()
 assert.equal(scrolled,'.countdown-panel');assert.equal(page.data.countdownOpen,true)
 page.onCountdownTitleInput({detail:{value:'考试'}})
 page.onCountdownDateChange({detail:{value:'2099-12-30'}});page.onCountdownSave()
 assert.equal(page.data.countdowns.length,1)
 const entry=page.data.countdowns[0]
 page.onCountdownDelete({currentTarget:{dataset:{id:entry.id}}})
 page.loadCountdowns('student-b');h.modals[0].success({confirm:true})
 assert.equal(page.data.countdowns.length,0)
 page.loadCountdowns('student-a');assert.equal(page.data.countdowns.length,1)
 page.onCountdownDelete({currentTarget:{dataset:{id:entry.id}}});h.modals[1].success({confirm:true})
 assert.equal(page.data.countdowns.length,0);assert.equal(h.requests.length,0)
})
test('school photo provenance remains in data while favorites have separate full-width actions',()=>{
 const detail=fs.readFileSync(path.join(root,'packages/schools/detail/detail.wxml'),'utf8')
 const profile=fs.readFileSync(path.join(root,'pages/profile/profile.wxml'),'utf8')
 const school=fs.readFileSync(path.join(root,'packages/schools/detail/detail.ts'),'utf8')
 assert.doesNotMatch(detail,/class="photo-credit"/)
 assert.match(detail,/bindtap="onPreviewPhoto"/)
 assert.match(school,/photoLicense:/)
 assert.match(profile,/class="favorite-row"/)
 assert.match(profile,/class="favorite-actions"/)
 assert.match(profile,/bindtap="onFavoriteOpen"/)
 assert.match(profile,/bindtap="onFavoriteReader"/)
})
test('admin identity binding jumps to the visible editor and offers multi-role entry',()=>{
 const admin=fs.readFileSync(path.join(root,'pages/admin/admin.ts'),'utf8')
 const template=fs.readFileSync(path.join(root,'pages/admin/admin.wxml'),'utf8')
 assert.match(admin,/pageScrollTo\(\{scrollTop:0,duration:240\}\)/)
 assert.match(admin,/onOpenMyIdentity\(\)/)
 assert.match(template,/bindtap="onOpenMyIdentity"/)
})


test('manual semester calibration is a visible save flow, separate from browsing history', () => {
  const planTs = fs.readFileSync(path.join(root, 'pages/classroom/classroom.ts'), 'utf8')
  const planWxml = fs.readFileSync(path.join(root, 'pages/classroom/classroom.wxml'), 'utf8')
  assert.match(planWxml, /手动校准当前学期/)
  assert.match(planWxml, /选择当前阶段/)
  assert.match(planWxml, /bindtap="onStageChange"/)
  assert.doesNotMatch(planWxml, /正在查看：/)
  assert.match(planWxml, /档案保存：/)
  assert.match(planWxml, /class="semester-rail" scroll-x/)
  assert.match(planWxml, /bindtap="onToggleStageCalibration"/)
  assert.doesNotMatch(planWxml, /将正在查看的阶段设为当前|固定当前学期/)
  assert.match(fs.readFileSync(path.join(root, 'pages/classroom/classroom.wxss'), 'utf8'), /\.semester-rail\{/)
  assert.match(planTs, /stageCalibrationMode/)
  assert.match(planTs, /saveCurrentStage\(stage\.code, expected, 'manual', expectedMode\)/)
})

test('today workbench keeps countdown titles visible and supports editing without losing local entries', () => {
  const homeTs = fs.readFileSync(path.join(root, 'pages/index/index.ts'), 'utf8')
  const homeWxml = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
  assert.match(homeWxml, /class="[^"]*countdown-summary[^"]*"/)
  assert.match(homeWxml, /我的倒数日/)
  assert.match(homeWxml, /countdownPreview/)
  assert.match(homeWxml, /onCountdownEdit/)
  assert.match(homeWxml, /onCountdownDelete/)
  assert.match(homeTs, /countdownPreview:active\.slice\(0,3\)/)
  assert.match(homeTs, /已过期/)
  assert.doesNotMatch(homeTs, /filter\(e=>e\.remainingDays>=0\)/)
  assert.match(homeWxml, /start="\{\{countdownPickerStart\}\}"/)
  assert.match(homeTs, /onCountdownEdit\(event:WechatMiniprogram\.BaseEvent\)/)
  assert.match(homeTs, /onCountdownCancelEdit\(\)/)
})

test('countdown keeps expired events visible and edits/deletes without discarding other local records', () => {
 const h=harness();h.auth.saveAuthResult(authFixture());const page=h.page('pages/index/index')
 const key='jiuchen-countdowns-v1:'+id
 h.storage.set(key,[{id:'expired',title:'旧考试',date:'2020-01-01'},{id:'future',title:'目标日期',date:'2099-12-31'},{legacyRecord:true}])
 page.loadCountdowns(id)
 assert.equal(page.data.countdowns.length,2)
 assert.deepEqual(page.data.countdowns.map(entry=>entry.id),['future','expired'],'upcoming events sort before expired events while expired records remain accessible')
 const expired=page.data.countdowns.find(entry=>entry.id==='expired')
 assert.ok(expired)
 assert.match(expired.remainingLabel,/已过期/)
 page.onCountdownEdit({currentTarget:{dataset:{id:'expired'}}})
 page.onCountdownTitleInput({detail:{value:'旧考试更新'}})
 page.onCountdownSave()
 const afterEdit=h.storage.get(key)
 assert.equal(afterEdit.find(e=>e && e.id==='expired').title,'旧考试更新')
 assert.ok(afterEdit.some(e=>e && e.legacyRecord===true),'unknown local records must survive an edit')
 page.onCountdownDelete({currentTarget:{dataset:{id:'future'}}})
 h.modals.at(-1).success({confirm:true})
 const afterDelete=h.storage.get(key)
 assert.equal(afterDelete.some(e=>e && e.id==='future'),false)
 assert.ok(afterDelete.some(e=>e && e.legacyRecord===true),'unknown local records must survive a delete')
})

test('opportunity navigation keeps all six reference sections and profile identity details remain accessible', () => {
  const newsTs = fs.readFileSync(path.join(root, 'pages/news/news.ts'), 'utf8')
  const profileTs = fs.readFileSync(path.join(root, 'pages/profile/profile.ts'), 'utf8')
  const profileWxml = fs.readFileSync(path.join(root, 'pages/profile/profile.wxml'), 'utf8')
  assert.match(newsTs, /const NEWS_SECTIONS = \['最新', '全部'\]/)
  assert.match(newsTs, /uniqueTags\(cards\)/)
  assert.match(profileTs, /onToggleIdentityDetails\(\)/)
  assert.match(profileWxml, /identity-settings-toggle/)
  assert.match(profileWxml, /onCopyIdentity/)
  assert.match(profileWxml, /onSwitchIdentity/)
})


test('plan editor exposes the active read-only session state in its controls',()=>{
 const source=fs.readFileSync(path.join(root,'pages/plan-editor/plan-editor.ts'),'utf8')
 const template=fs.readFileSync(path.join(root,'pages/plan-editor/plan-editor.wxml'),'utf8')
 assert.match(source,/readOnly:\s*false/)
 assert.match(source,/readOnly:\s*isReadOnly\(\)/)
 assert.match(template,/read-only="\{\{readOnly\}\}"/)
 assert.match(template,/disabled="\{\{saving\}\}"/)
 assert.match(template,/wx:if="\{\{!readOnly && !loading && !loadError\}\}"/)
})
