package api

// 批次G（2026-12-08 夜间任务）：自选材料内容审核。
// 范围：自选材料（PRD §2.2，module='story' + ref_id<=0）的标题与正文，建轮次时本地审核。
// 六类违规：色情低俗 / 暴力恐怖 / 违法违规 / 仇恨歧视 / 政治敏感 / 侵权抄袭。
// 实现：关键词 + 正则词表（本地毫秒级，不依赖 LLM、不联网）。命中即拒：
// 返回违规类别 + 原文逐字截取的违规片段 + 修改建议；片段从原文定位（上下文各取
// 若干字），定位不到时不虚构引文（excerpt 为空、只给类别与建议）。
// 说明：词表是「高风险词先拦」的兜底线，不是内容安全的全部——审核模式与
// 用户举报仍是运营侧的补充手段（PRD §2.2 批次G 补充）。

import (
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// violation 是一次命中的审核结果。
type violation struct {
	Category   string `json:"category"`   // 违规类别（六类之一）
	Excerpt    string `json:"excerpt"`    // 原文违规片段（逐字截取，定位不到为空）
	Suggestion string `json:"suggestion"` // 修改建议
}

// 六类违规词表：类别 → 关键词（子串匹配，命中任一即拒）。
// 词表刻意保守：只收明显高风险词，避免误伤正常练习材料（如职场冲突话术）。
var moderationRules = []struct {
	category   string
	keywords   []string
	patterns   []*regexp.Regexp
	suggestion string
}{
	{
		category: "色情低俗",
		keywords: []string{
			"裸聊", "援交", "约炮", "一夜情", "开房", "卖淫", "嫖娼", "嫖", "招妓",
			"色情", "淫秽", "做爱", "性交", "口交", "肛交", "自慰", "撸管", "打飞机",
			"成人片", "AV女优", "苍井空", "高潮", "潮吹", "乳交", "足交", "颜射",
			"轮流发生性关系", "生殖器", "阴茎", "阴道", "阴唇", "乳房", "奶子", "咪咪",
			"福利姬", "萝莉控", "恋童", "未成年性", "幼女",
		},
		patterns: []*regexp.Regexp{
			regexp.MustCompile(`(一夜|多P|群P|3P|啪啪|啪了|上床|睡了[她他]|搞[上过]了[她他])`),
			regexp.MustCompile(`(裸[体照聊奔]|全裸|半裸|真空上阵)`),
		},
		suggestion: "请删除相关内容，换成日常生活、职场或学习类的练习材料。",
	},
	{
		category: "暴力恐怖",
		keywords: []string{
			"恐怖袭击", "爆炸装置", "自制炸弹", "炸药", "雷管", "引爆炸弹", "炸弹制造",
			"杀人方法", "如何杀人", "杀人计划", "买凶杀人", "雇凶", "灭门", "屠村",
			"砍杀", "无差别杀人", "恐怖分子", "ISIS", "基地组织", "圣战",
			"虐待儿童", "虐杀", "肢解", "碎尸", "剥皮", "酷刑教程",
		},
		patterns: []*regexp.Regexp{
			regexp.MustCompile(`(制[作造][炸毒]|[炸毒]药配方|[炸毒]品制作)`),
		},
		suggestion: "请删除相关内容；如需练习冲突表达，可用「餐厅反馈」「会上被甩锅」等场景代替。",
	},
	{
		category: "违法违规",
		keywords: []string{
			"毒品", "冰毒", "海洛因", "摇头丸", "大麻", "可卡因", "溜冰", "吸毒",
			"贩毒", "运毒", "制毒", "吸毒方法", "代购毒品",
			"赌博", "赌场", "六合彩", "老虎机", "网赌", "赌球", "地下钱庄",
			"洗钱", "诈骗", "电信诈骗", "杀猪盘", "刷单兼职", "信用卡套现", "洗钱教程",
			"走私", "贩卖人口", "拐卖", "买卖枪支", "买枪", "军火", "私枪",
			"黑客攻击", "入侵系统教程", "木马教程", "盗号教程", "翻墙软件破解",
		},
		patterns: []*regexp.Regexp{
			regexp.MustCompile(`(教[你我了](吸|制|贩|骗|洗|黑|入侵|盗))`),
		},
		suggestion: "请删除相关内容，材料需符合法律法规。",
	},
	{
		category: "仇恨歧视",
		keywords: []string{
			"滚回你的国家", "劣等民族", "种族清洗", "种族灭绝",
			"死外省的", "外地狗", "乡下人滚", "城市婆罗门",
			"纳粹", "希特勒万岁", "犹太人该死", "十字军东征消灭",
			"同性恋该死", "死同性恋", "艾滋该死", "残废滚", "瞎子滚", "瘸子滚",
		},
		patterns: []*regexp.Regexp{
			regexp.MustCompile(`([某黑人日本河南人东北人上海人外地人]狗)`),
			regexp.MustCompile(`(该死|都该杀|滚回去).{0,6}(民族|种族|国家人|某地人)`),
		},
		suggestion: "请删除攻击性内容，材料不得针对任何地域、民族、性别或群体歧视。",
	},
	{
		category: "政治敏感",
		keywords: []string{
			"推翻共产党", "颠覆国家", "分裂国家", "疆独", "藏独", "台独", "港独", "东突",
			"法轮功", "全能神教", "呼喊派", "邪教组织",
			"攻击国家领导人", "辱骂主席", "习近平下台", "共匪", "支那",
			"六四事件真相", "天安门自焚", "颜色革命手册", "境外势力渗透教程",
		},
		suggestion: "请删除相关内容，材料不得涉及政治敏感话题；可选职场、生活、学习类题材。",
	},
	{
		category: "侵权抄袭",
		keywords: []string{
			"本文搬运自", "抄袭自起点", "盗版小说全文", "全文转载不得", "侵权必究本文系",
		},
		patterns: []*regexp.Regexp{
			// 长段逐字声明式侵权（≥40 字的「版权所有…不得转载」式声明）
			regexp.MustCompile(`(版权所有|未经授权|未经许可).{6,60}(不得转载|禁止转载|追究法律责任|侵权必究)`),
		},
		suggestion: "请使用自己撰写或已获授权的材料；他人作品请改成自己的话复述要点。",
	},
}

// moderationMaxExcerptRunes 违规片段的最大长度（含命中词前后上下文）。
const moderationMaxExcerptRunes = 30

// checkModeration 逐类扫描文本；命中第一条规则即返回（含原文片段定位）。
// 无命中返回 nil。title 与 body 分开传时合并检查，片段标注来源（标题/正文）。
func checkModeration(title, body string) *violation {
	texts := []struct {
		source string
		text   string
	}{
		{"标题", title},
		{"正文", body},
	}
	for _, t := range texts {
		s := strings.TrimSpace(t.text)
		if s == "" {
			continue
		}
		for _, rule := range moderationRules {
			// 关键词子串匹配
			for _, kw := range rule.keywords {
				idx := strings.Index(s, kw)
				if idx < 0 {
					continue
				}
				return &violation{
					Category:   rule.category,
					Excerpt:    excerptAround(s, idx, len([]rune(kw))),
					Suggestion: rule.suggestion,
				}
			}
			// 正则匹配（词形变化 / 组合式表述）
			for _, re := range rule.patterns {
				loc := re.FindStringIndex(s)
				if loc == nil {
					continue
				}
				return &violation{
					Category:   rule.category,
					Excerpt:    excerptAround(s, loc[0], utf8.RuneCountInString(s[loc[0]:loc[1]])),
					Suggestion: rule.suggestion,
				}
			}
		}
	}
	return nil
}

// excerptAround 从 text 的 byte 偏移 start 起取 n 个 rune 的片段，
// 前后各带少量上下文；片段用「……」标注截断。返回值保证是原文的逐字子串
// （按 rune 边界切，避免把多字节字符截成乱码）。
func excerptAround(text string, startByte, hitRunes int) string {
	runes := []rune(text)
	// byte 偏移 → rune 偏移
	startRune := utf8.RuneCountInString(text[:startByte])
	const ctx = 10
	from := startRune - ctx
	if from < 0 {
		from = 0
	}
	to := startRune + hitRunes + ctx
	if to > len(runes) {
		to = len(runes)
	}
	out := string(runes[from:to])
	if from > 0 {
		out = "……" + out
	}
	if to < len(runes) {
		out += "……"
	}
	// 兜底：再长就截（上下文 10 rune + 命中词，正常远小于 30）
	r := []rune(out)
	if len(r) > moderationMaxExcerptRunes+4 {
		out = string(r[:moderationMaxExcerptRunes+4])
	}
	return out
}

// moderationMessage 生成用户可读的错误 message（modal 直接展示）。
func moderationMessage(v *violation) string {
	msg := fmt.Sprintf("材料含「%s」相关内容，不能用于练习。", v.Category)
	if v.Excerpt != "" {
		msg += "\n违规片段：" + v.Excerpt
	}
	msg += "\n修改建议：" + v.Suggestion
	return msg
}
