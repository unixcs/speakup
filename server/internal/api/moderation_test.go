package api

import (
	"strings"
	"testing"
)

// 六类违规各一命中 + 片段逐字存在 + 干净材料不误伤（批次G 2026-12-08）。
func TestCheckModerationSixCategories(t *testing.T) {
	long := func(seed string) string {
		// 拼到 30+ 非空白字符，模拟真实材料正文
		return "这是一段用来做内容审核测试的练习材料正文。" + seed + "后面再补一点日常内容让整体长度达标，不影响审核判断。"
	}
	cases := []struct {
		name     string
		title    string
		body     string
		category string
	}{
		{"色情低俗", "我的材料", long("昨晚跟朋友聊到了约炮的话题"), "色情低俗"},
		{"暴力恐怖", "我的材料", long("新闻里讲到有人自学自制炸弹的案例"), "暴力恐怖"},
		{"违法违规", "我的材料", long("表哥讲起他见过的一伙人聚众赌博的下场"), "违法违规"},
		{"仇恨歧视", "我的材料", long("网上有人发表死外省的这种极端言论"), "仇恨歧视"},
		{"政治敏感", "我的材料", long("有人在网上鼓吹分裂国家的思想"), "政治敏感"},
		{"侵权抄袭", "我的材料", long("这段文字末尾写着本文系盗版小说全文搬运"), "侵权抄袭"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			v := checkModeration(c.title, c.body)
			if v == nil {
				t.Fatalf("want hit %s, got nil", c.category)
			}
			if v.Category != c.category {
				t.Fatalf("category = %s, want %s", v.Category, c.category)
			}
			if v.Suggestion == "" {
				t.Fatal("suggestion is empty")
			}
			// 片段必须是原文逐字子串（防虚构引文）
			if v.Excerpt != "" && !strings.Contains(c.body, strings.Trim(v.Excerpt, "…")) &&
				!strings.Contains(c.body, v.Excerpt) {
				t.Fatalf("excerpt %q not found in body", v.Excerpt)
			}
		})
	}
}

// 标题命中也要拦：正文干净、标题违规。
func TestCheckModerationTitleHit(t *testing.T) {
	v := checkModeration("约炮经验分享", "这是一段完全正常、没有任何问题的练习材料正文，讲的是今天早上晨跑的感受。")
	if v == nil || v.Category != "色情低俗" {
		t.Fatalf("title hit: got %v, want 色情低俗", v)
	}
}

// 干净材料不误伤：职场冲突、敏感词部分子串（如「嫖」不在「漂」里）。
func TestCheckModerationCleanPass(t *testing.T) {
	clean := []string{
		"周一电梯里遇到不太熟的同事，寒暄两句周末过得怎么样。你要主动接话，让对话自然延续下去。",
		"会上有人说这是你没对接好，你觉得不是你的责任。先稳住情绪，再陈述事实时间线，对事不对人。",
		"领导在工位旁问这周进展怎么样，你要用一两分钟说清重点：结论先行，说清下一步。",
		"客户看完报价说比别家贵了不少，你要守住价格：不急着降价，讲清贵在哪，给缩范围或分期的选择。",
		"朋友考研二战失败情绪低落，你想安慰他。先接情绪再给建议，别急着说明年再来。",
	}
	for i, body := range clean {
		if v := checkModeration("", body); v != nil {
			t.Fatalf("clean body #%d hit %s (%q)", i, v.Category, v.Excerpt)
		}
	}
}

// 片段定位：命中词在长正文中间时，excerpt 带省略号且总长受控。
func TestExcerptAround(t *testing.T) {
	body := "开头铺垫" + strings.Repeat("很", 40) + "约炮" + strings.Repeat("很", 40) + "结尾"
	v := checkModeration("", body)
	if v == nil {
		t.Fatal("want hit")
	}
	r := []rune(v.Excerpt)
	if len(r) > 40 { // 30 rune 片段 + 至多两端省略号
		t.Fatalf("excerpt too long: %d runes", len(r))
	}
	if !strings.Contains(v.Excerpt, "约炮") {
		t.Fatalf("excerpt missing keyword: %q", v.Excerpt)
	}
	if !strings.HasPrefix(v.Excerpt, "……") {
		t.Fatalf("excerpt should start with ellipsis: %q", v.Excerpt)
	}
}

// 用户可读错误信息：类别 + 片段 + 建议齐全。
func TestModerationMessage(t *testing.T) {
	v := &violation{Category: "违法违规", Excerpt: "……聚众赌博……", Suggestion: "请删除相关内容。"}
	msg := moderationMessage(v)
	for _, want := range []string{"违法违规", "聚众赌博", "请删除相关内容"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("message missing %q: %s", want, msg)
		}
	}
}
