// 从当前四套版块预设生成墨月标准审查模板。
// 这些文件用于墨月的 schema / initvar / 变量更新规则检查。
// 插件运行时仍使用预设/版块里的兼容文件，不直接读取本目录。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { MVU_PRESETS, readPresetFiles, assembleSections } from '../core/mvupreset.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = join(root, '参考规范', '墨月标准');

const recordType = fields => `Record<string, { ${fields.join('; ')} }>`;
const meterType = '{ 当前: number; 上限: number }';
const baseRules = presetId => {
  const core = '名称: string; 公开名号: string[]; 归属: string[]';
  const common = {
    世界: recordType([core, '概要: string', '适用法则: string[]', '内容: string']),
    世界法则: recordType([core, '概要: string', '内容: string']),
    角色: recordType([core, '私人称呼: string[]', '活跃: boolean', '身份: string', '与主角关系: string', '好感: number', '外貌: string', '性格: string', '状态: string', '所在地: string', '装扮: Record<string, string>', '等级?: number']),
    技能: recordType([core, '活跃: boolean', '描述: string', '定义: string', '熟练度?: string', '经验?: number']),
    物品: recordType([core, '活跃: boolean', '数量: number', '描述: string', '状况: string', '定义: string', '容量: string', '开启: string']),
    事项: recordType([core, '活跃: boolean', '类型: string', '关键对象: string[]', '触发时间: string', '阶段: string', '进度: string', '描述: string']),
    地点: recordType([core, '层级: string', '描述: string', '关键元素: string[]', '现状: string']),
    势力: recordType([core, '类型: string', '描述: string', '关系: Record<string, string>', '现状: string', '声望?: number']),
    据点: recordType([core, '类型: string', '所在地: string', '描述: string', '人员: string', '现状: string']),
    群组: recordType([core, '类型: string', '人数: number', '描述: string', '现状: string']),
    载具: recordType([core, '活跃: boolean', '类型: string', '描述: string', '状况: string', '所在地: string']),
    特定名词: recordType([core, '概要: string', '内容: string']),
  };
  const rules = {
  变量更新规则: {
    世界: {
      type: common.世界,
      check: '只在正文明确建立、改名或改变世界基础设定时更新。回忆、传闻和梦境不改变当前世界记录。',
    },
    世界法则: {
      type: common.世界法则,
      check: '只有正文明确出现、改变或失效的世界规则才建立或更新。临时规则到期后保留记录并写明失效。',
    },
    当前场景: {
      当前世界: { type: 'string', check: '只有主角实际进入另一个世界或世界编号被正文明确改变时更新。回忆、梦境和听人提起别的世界不更新。' },
      时间: { type: 'string', check: '只有正文明确经过时间或时间发生变化时更新。使用当前卡已约定的纪元、日期和时间格式。' },
      当前地点: { type: 'string', check: '只有主角实际到达、离开或换到另一个地点时更新。回忆、梦境和听人说起别处不改变当前地点。' },
      天气: { type: 'string', check: '只有正文明确出现天气变化时更新。' },
      环境: { type: 'string', check: '只有正文明确出现当前环境变化时更新。' },
    },
    主角: {
      身份: { type: 'string', check: '只有剧情明确改变主角身份、职业或地位时更新。编号始终保持 char00000。' },
      状态: { type: 'string', check: '只记录正文已经呈现的身体和处境变化，不把推测或计划写成当前状态。' },
    },
    角色: {
      type: common.角色,
      check: '只为有名字且与主角发生实际互动的角色建立或更新记录。已离场、结束或死亡的常驻角色保留记录并把活跃改为 false，不删除。好感只有在角色本人亲身感受到具体言行时才改变。',
    },
    技能: {
      type: common.技能,
      check: '只有主角或角色学会、展示或失去一项有名字的本事时建立或更新。技能失去时把活跃改为 false，不删除。',
    },
    物品: {
      type: common.物品,
      check: '获得新物品时一次插入完整记录。同一种物品已有记录时只改数量或归属。物品用完、丢失或送出时数量归零或把活跃改为 false，不删除。',
    },
    事项: {
      type: common.事项,
      check: '只有主角明确接下、双方明确答应或已经成立的约定、计划、委托、目标和待办才建立事项。进展改进度或阶段。结束后保留记录并把活跃改为 false。',
    },
    地点: {
      type: common.地点,
      check: '只有主角到达或剧情在一个有名字的地点实际发生时建立地点。归属只写直接包含它的上级地点。',
    },
    势力: {
      type: common.势力,
      check: '只有剧情实际出现并会影响后续的组织建立势力记录。势力关系和现状只在正文明确变化时更新。',
    },
    据点: {
      type: common.据点,
      check: '只有剧情实际出现并会被再次使用的设施或居所建立据点记录。所有者写归属，地点写所在地。',
    },
    群组: {
      type: common.群组,
      check: '只有剧情实际出现并会被再次引用的非正式团体建立群组记录。人数只在正文有依据时改变。',
    },
    载具: {
      type: common.载具,
      check: '载具获得、转手、移动、损坏或离场时更新对应字段。离场保留记录并把活跃改为 false。',
    },
    特定名词: {
      type: 'Record<string, { 名称: string; 公开名号: string[]; 归属: string[]; 概要: string; 内容: string }>',
      check: '只有剧情中新出现并会影响后续理解的黑话、暗号或专门名词建立记录。',
    },
    记事: {
      摘要: { type: 'string[]', check: '每轮只追加一条已经发生的事实摘要。回顾旧事且没有新进展时明确写无新进展，不编造原话和细节。' },
      总结: { type: 'Record<string, { 名称: string; 时间范围: string; 内容: string; 关键词: string[] }>', check: '只有本轮明确要求写总结时才追加。总结写剧情走向和变化，不重复摘要细节。' },
      未了结: { type: 'Record<string, { 名称: string; 起因: string; 进度: string; 关键点: string; 关键对象: string[]; 活跃: boolean }>', check: '只记录已经开头但尚未有结果的伏笔、秘密、承诺和欠下的东西。有结果时保留记录并把活跃改为 false，不删除。' },
      经历: { type: 'Record<string, { 对象: string; 来源: string; 名称: string; 世界: string; 时间: string; 起因: string; 经过: string; 结果: string; 关联对象: string[]; 关联事件: string[]; 更正: string }>', check: '只记录已经确认并能解释对象当前状态的经历。对象填真实编号，主角固定使用 char00000。关联事件只能引用事项、未了结或已归档大总结。' },
    },
  },
  };

  rules.变量更新规则.主角.等级 = { type: 'number', check: '只有正文明确变强、升级或作者明确指定时更新。' };
  rules.变量更新规则.主角.属性 = { type: 'Record<string, number>', check: '只在正文明确分配或改变属性时更新。玩家没有指定属性点去向时不替玩家分配。' };
  rules.变量更新规则.主角.经验 = { type: '{ 当前: number; 升级所需: number }', check: '完成任务、战胜强敌或重大发现时按正文明确给出的经验增减。升级时同步扣除原升级所需并按新等级重算升级所需。' };
  rules.变量更新规则.主角.属性点 = { type: 'number', check: '升级时增加。只有玩家明确把属性点分配到某项时才减少。' };
  rules.变量更新规则.角色.type = common.角色;
  rules.变量更新规则.技能.type = common.技能;
  rules.变量更新规则.势力.type = common.势力;

  if (presetId === '战斗向' || presetId === '全面向') {
    const combatFields = [
      '等级: number', '属性: Record<string, number>', `资源: Record<string, ${meterType}>`,
      '防御?: Record<string, number>', '士气?: string', '弱点?: string', '终止条件?: string',
      '当前形态?: string', '当前载具?: string',
    ];
    const combatRole = recordType([core, '私人称呼: string[]', '活跃: boolean', '身份: string', '与主角关系: string', '好感: number', '外貌: string', '性格: string', '状态: string', '所在地: string', '装扮: Record<string, string>', ...combatFields, '立场?: string', '附属?: { 来源技能: string; 到期: string; 维持代价: string; 行动: string; 消失后果: string }']);
    const combatSkill = recordType([core, '活跃: boolean', '描述: string', '定义: string', '熟练度?: string', '经验?: number', '品质?: string', '类型?: string', '标签?: string[]', '射程?: string', '范围?: string', '冷却?: string', '消耗?: string', '动作?: string', '需维持?: boolean', '维持代价?: string', '效果?: string[]']);
    const combatItem = recordType([core, '活跃: boolean', '数量: number', '描述: string', '状况: string', '定义: string', '容量: string', '开启: string', '品质?: string', '部位?: string', '已装备?: boolean', '标签?: string[]', '射程?: string', '伤害类型?: string', '防御加成?: Record<string, number>', `载量?: { 当前: number; 上限: number; 单位: string }`, '可充能?: boolean', '兼容弹药?: string', '效果?: string[]']);
    Object.assign(rules.变量更新规则, {
      主角: {
        ...rules.变量更新规则.主角,
        属性: { type: 'Record<string, number>', check: '只在正文明确分配或改变属性时更新。' },
        资源: { type: `Record<string, ${meterType}>`, check: '只有正文明确造成伤害、恢复、消耗或上限变化时更新。当前值不能超过上限。' },
        防御: { type: 'Record<string, number>', check: '只有装备、状态或正文明确改变防御时更新。' },
        士气: { type: 'string', check: '只有战斗中出现明确鼓舞、动摇或溃逃事实时更新。' },
        弱点: { type: 'string', check: '只有正文明确发现或改变弱点时更新。' },
        终止条件: { type: 'string', check: '只有正文明确改变主角倒下或终止条件时更新。' },
        当前形态: { type: 'string', check: '只有形态实际启用、结束或切换时更新。' },
        当前载具: { type: 'string', check: '只有主角实际登上、离开或更换载具时更新。' },
      },
      当前场景: {
        ...rules.变量更新规则.当前场景,
        战斗中: { type: 'boolean', check: '只有战斗实际开始或结束时更新。' },
        回合: { type: 'number', check: '每完成一个完整战斗回合才递增。战斗结束后归零或按正文约定收尾。' },
        战况: { type: 'string', check: '只记录当前战斗局势的明确变化。' },
        我方: { type: 'string[]', check: '只有参战对象加入、退出或阵营明确改变时更新。' },
        敌方: { type: 'string[]', check: '只有参战对象加入、退出或阵营明确改变时更新。' },
      },
      角色: { type: combatRole, check: '角色基础规则照旧。战斗属性、资源、士气、立场和附属只在正文出现对应变化时同步更新。' },
      技能: { type: combatSkill, check: '技能只有在学习、使用、冷却、消耗、效果或熟练度发生明确变化时更新。' },
      物品: { type: combatItem, check: '装备、弹药和资源只在获得、使用、装备、损坏、充能或数量明确变化时更新。' },
      群组: { type: recordType([core, '类型: string', '人数: number', '描述: string', '现状: string', '编制?: number', '实力?: string', '当前指令?: string', '状况?: string', '士气?: string', '构成?: Record<string, string>', '附属?: { 来源技能: string; 到期: string; 维持代价: string; 行动: string; 消失后果: string }']), check: '只有战斗造成减员、溃散、全灭、指令或士气明确变化时更新人数和战斗字段。' },
      载具: { type: recordType([core, '活跃: boolean', '类型: string', '描述: string', '状况: string', '所在地: string', '完整度?: { 当前: number; 上限: number }', '防御?: Record<string, number>', `能源?: ${meterType}`, '机动?: string', '驾驶要求?: string']), check: '载具只在移动、受损、修复、能源变化或驾驶者变化有正文依据时更新。' },
      据点: { type: recordType([core, '类型: string', '所在地: string', '描述: string', '人员: string', '现状: string', '完整度?: { 当前: number; 上限: number }', '防御?: Record<string, number>', `能源?: ${meterType}`]), check: '据点防御、完整度和能源只在正文明确变化时更新。' },
      世界: { type: recordType([core, '概要: string', '适用法则: string[]', '内容: string', '冲突规模?: string', '超凡浓度?: string']), check: '世界基础记录照旧。冲突规模和超凡浓度只在正文明确改变世界危险基准时更新。' },
      状态效果: { type: recordType([core, '活跃: boolean', '类型: string', '倾向: string', '层数: number', '来源: string', '持续: string', '层数上限?: number', '施加者?: string', '可见性?: string', '需专注?: boolean', '效果?: string[]']), check: '只有状态效果被施加、叠加、消退、到期或可见性明确改变时更新。层数归零时保留记录并把活跃改为 false。' },
      效果: { type: recordType([core, '概要: string', '内容: string', '附加效果: string[]']), check: '只有效果定义本身被剧情明确揭示或改变时更新。' },
      形态: { type: recordType([core, '类型: string', '概要: string', '媒介: string', '消耗: string', '冷却: string', '变化: string', '附带: string[]', '内容: string']), check: '只有形态被获得、启用、失去或定义明确改变时更新。' },
    });
  }

  if (presetId === '生活向' || presetId === '全面向') {
    const lifePerson = ['装扮: Record<string, string>', '生理?: Record<string, number>', '心情?: string', '心声?: string', '姿态与交互?: string', '自我认知?: string', '喜好?: { 喜欢: string; 讨厌: string; 习惯: string }'];
    const feature = '{ 名称: string; 类别: string; 强度?: string; 说明?: string }[]';
    const lifeRoleFields = presetId === '全面向' ? [
      core, '私人称呼: string[]', '活跃: boolean', '存在类型?: string', '种族或类别?: string',
      '生理性别?: string', '性别认同?: string', '性别表现?: string', '诞生时间?: string', '年龄或存在时长?: string',
      '出身?: string', '身份: string', '职业?: string', '社会地位?: string',
      '关系: Record<string, { 称谓?: string; 态度: string[]; 好感?: number; 信任?: number; 依赖?: number; 亲密?: number; 敌意?: number; 恐惧?: number; 立场?: string; 说明?: string; 最近变化?: string }>',
      '体态?: Record<string, string>', '外貌: string', '妆容?: string',
      ...['性格特征','观念','偏好','习惯','风格'].map(k => k + '?: ' + feature),
      '亲密与性?: { 性取向?: string; 亲密取向?: string; 性观念?: string; 两性观念?: string; 贞操观?: string; 性经验概况?: string; 偏好: string[]; 边界: string[]; 禁忌: string[]; 同意原则?: string; 当前亲密状态?: string }',
      '特异点?: { 名称: string; 类型: string; 描述: string; 影响: string[]; 触发条件?: string; 可见性?: string; 活跃: boolean }[]',
      '备注?: string', '状态: string', '所在地: string', lifePerson[0], '特质?: string[]', '等级?: number',
      '属性?: Record<string, number>', `资源?: Record<string, ${meterType}>`, '防御?: Record<string, number>',
      '士气?: string', '弱点?: string', '终止条件?: string', '当前形态?: string', '当前载具?: string',
      '立场?: string', '附属?: { 来源技能: string; 到期: string; 维持代价: string; 行动: string; 消失后果: string }',
      ...lifePerson.slice(1,-1), '同行状态?: string', '最后互动摘要?: string',
    ] : [core, '私人称呼: string[]', '活跃: boolean', '身份: string', '与主角关系: string', '好感: number', '外貌: string', '性格: string', '状态: string', '所在地: string', '等级?: number', ...lifePerson, '同行状态?: string', '关系?: Record<string, string>', '最后互动摘要?: string'];
    const lifeRole = recordType(lifeRoleFields);
    Object.assign(rules.变量更新规则, {
      当前场景: {
        ...rules.变量更新规则.当前场景,
        温度: { type: 'string', check: '只有正文明确出现温度变化时更新。' },
        经过天数: { type: 'number', check: '每经过一个午夜增加 1。没有跨过午夜时不增加。' },
        世界现状: { type: '{ 秩序: string; 风气: string; 民意: string }', check: '只有社会秩序、风气或民意在正文发生可确认变化时更新。' },
      },
      角色: { type: lifeRole, check: presetId === '全面向' ? '只记已确认的长期差异。分开外貌、体态、妆容与装扮。关系按对象编号单向更新，主角为 char00000，称谓与多项态度并存，六项分值各自可选，范围 -100 到 100。特征按类别和名称定位。亲密资料和特异点按需建立，不从好感推断同意。离场时保留记录并将活跃改为 false。' : '角色基础规则照旧。生活字段只在正文呈现相应身体、情绪、行动、关系或离场变化时更新。' },
      主角: {
        ...rules.变量更新规则.主角,
        装扮: { type: 'Record<string, string>', check: '只在正文明确换穿、脱下或整理装扮时更新。' },
        生理: { type: 'Record<string, number>', check: '只在经过时间、吃喝、睡眠、洗漱或正文明确的身体变化后更新。数值越高表示状态越好。' },
        心情: { type: 'string', check: '只记录正文已经呈现的情绪变化，不把推测当成心情。' },
        心声: { type: 'string', check: '只有正文明确展示主角此刻的想法时更新。' },
        姿态与交互: { type: 'string', check: '只在正文明确改变当前动作、姿态或互动对象时更新。' },
        自我认知: { type: 'string', check: '只有主角对自己的看法在正文发生明确变化时更新。' },
        喜好: { type: '{ 喜欢: string; 讨厌: string; 习惯: string }', check: '只有正文明确表现出新的喜欢、讨厌或习惯时更新。' },
      },
      事项: { type: recordType([core, '活跃: boolean', '类型: string', '关键对象: string[]', '触发时间: string', '阶段: string', '进度: string', '描述: string', '重复?: string', '地点?: string', '提醒?: string']), check: '日程字段只在明确建立、触发、改期或取消时更新。' },
      据点: { type: recordType([core, '类型: string', '所在地: string', '描述: string', '人员: string', '现状: string', '安全?: string', '入口?: string', '公共设施?: string[]', '房间?: Record<string, string>', ...(presetId === '全面向' ? ['完整度?: { 当前: number; 上限: number }', '防御?: Record<string, number>', '能源?: { 当前: number; 上限: number }'] : [])]), check: '居所字段只在安全、入口、设施、房间或人员状态有正文变化时更新。' },
      物品: { type: recordType([core, '活跃: boolean', '数量: number', '描述: string', '状况: string', '定义: string', '容量: string', '开启: string', '用途?: string', '来历?: string', ...(presetId === '全面向' ? ['品质?: string', '部位?: string', '已装备?: boolean', '标签?: string[]', '射程?: string', '伤害类型?: string', '防御加成?: Record<string, number>', '载量?: { 当前: number; 上限: number; 单位: string }', '可充能?: boolean', '兼容弹药?: string', '效果?: string[]'] : [])]), check: '物品基础规则照旧。用途和来历只在正文明确得知或改变时更新。' },
      载具: { type: recordType([core, '活跃: boolean', '类型: string', '描述: string', '状况: string', '所在地: string', '能源?: { 当前: number; 上限: number }', '型号?: string', '标识?: string', '外观?: string', '内饰?: string', '驾驶者?: string', '座位?: number', '性能?: Record<string, string>', '来历?: string', ...(presetId === '全面向' ? ['完整度?: { 当前: number; 上限: number }', '防御?: Record<string, number>', '机动?: string', '驾驶要求?: string'] : [])]), check: '载具生活字段只在正文明确出现移动、能源、驾驶、乘坐、外观或来历变化时更新。' },
      世界: { type: recordType([core, '概要: string', '适用法则: string[]', '内容: string', '时代背景?: string', '科技水平?: string', '社会风气?: string', ...(presetId === '全面向' ? ['冲突规模?: string', '超凡浓度?: string'] : [])]), check: '世界基础设定只在正文明确揭示或改变时更新。' },
      世界法则: { type: recordType([core, '概要: string', '内容: string', '生效范围?: string', '影响对象?: string', '执行强度?: string', '到期?: string']), check: '世界法则只在生效范围、影响对象、执行强度或到期状态有明确变化时更新。' },
      传闻: { type: recordType([core, '类型: string', '渠道: string', '褒贬: string', '来源: string', '内容: string', '可信度: string', '传播范围: string', '热度: string']), check: '只有主角或在场角色实际听到、看到或传播会影响后续的新闻、传闻和怪谈才建立或更新。可信度需要证据才能改变，热度随正文中的传播或沉寂变化。' },
    });
  }

  rules.变量更新规则.记事.大总结 = { type: 'Record<string, { 名称: string; 别称: string[]; 时间范围: string; 关键对象: string[]; 关联对象: string[]; 来自: string; 起因: string; 经过: string; 结果: string; 影响: string }>', check: '只有明确需要归档一个完整事件时才追加大总结。写已经发生的事实和结果，不把计划写成结果。' };
  if (presetId === '全面向') {
    const p = rules.变量更新规则.主角;
    for (const key of ['存在类型','种族或类别','生理性别','性别认同','年龄或存在时长','外貌','妆容','体态','风格']) {
      const type = key === '体态' ? 'Record<string, string>' : key === '风格' ? '{ 名称: string; 类别: string; 强度?: string; 说明?: string }[]' : 'string';
      p[key] = {type,check:'按原卡或玩家确认的信息记录，未知、不适用时不写。'};
    }
  }
  const table=rules.变量更新规则;
  Object.assign(table.主角,{
    编号:{type:'string',check:'固定 char00000，不修改。'},
    名称:{type:'string',check:'只使用确认的主角名称。'},
    公开名号:{type:'string[]',check:'只写公开别称。'},
    归属:{type:'string[]',check:'记录已确认的直接归属编号。'},
  });
  if(presetId!=='必装'){
    table.主角.特质={type:'string[]',check:'使用特质表中的编号，不重复抄定义。'};
    if(!table.角色.type.includes('特质?:'))table.角色.type=table.角色.type.replace(/ }>$/,'; 特质?: string[] }>');
    table.特质={ type: recordType([core, '类型: string', '概要: string', '内容: string', '效果?: string[]', '来历: string']), check: '只有特质被获得、失去或剧情明确揭示新效果时更新。' };
  }
  return rules;
};

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  mkdirSync(outRoot, { recursive: true });
  for (const presetId of Object.keys(MVU_PRESETS)) {
    const files = await readPresetFiles(presetId, p => readFileSync(join(root, p), 'utf8'));
    const parts = assembleSections(presetId, files, { withRules: true });
    const dir = join(outRoot, presetId);
    mkdirSync(dir, { recursive: true });
    const schema = parts.schema.replace('const Schema = z.object', 'export const Schema = z.object');
    const rules = baseRules(presetId);
    writeFileSync(join(dir, 'schema.js'), schema.replace(/^\/\/ 由 .*\n/m, ''), 'utf8');
    writeFileSync(join(dir, 'initvar.yaml'), stringify(parts.initVar), 'utf8');
    writeFileSync(join(dir, '变量更新规则.yaml'), stringify(rules), 'utf8');
  }
  const note = [
    '# 墨月标准模板',
    '',
    '这些文件由 参考规范/生成墨月标准模板.mjs 从当前四套预设生成。',
    '',
    '- schema.js 是可独立交给墨月检查的 Zod 4 变量结构脚本。',
    '- initvar.yaml 是不带 stat_data 外壳的开局变量。',
    '- 变量更新规则.yaml 只写真实路径、类型和自然语言更新条件。',
    '- 插件安装链仍使用 预设/版块/ 下的模块文件、JSON 初始变量和 JSONPatch 输出格式。这里的标准模板用于审查和后续重新生成，不能直接替换运行时文件。',
    '- 墨月模板只保留需要专门约束的规则，未列出的字段仍按结构和正文事实正常更新。',
    '- 当前墨月交叉检查器按静态 Schema 入口展开字段，不能展开本项目运行时的「定义块/加字段」装配过程。它对这类文件可能报告“Schema 缺少开局值字段”；本项目另用生成器重建、四套标准测试和四套单文件格式检查覆盖，不能把这条静态限制当成真机通过。',
    '',
  ].join('\n');
  writeFileSync(join(outRoot, '说明.md'), note, 'utf8');
  console.log('已生成 ' + outRoot);
}
