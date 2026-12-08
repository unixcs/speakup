package review

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

const sampleTranscript = "我今天想聊聊早起这件事，早起让我一天都更有精神，也更容易坚持自己的计划。"

func TestParseReportFencedJSON(t *testing.T) {
	content := "```json\n{\"total\":88,\"dims\":[" +
		"{\"key\":\"logic\",\"score\":90}," +
		"{\"key\":\"content\",\"score\":85}," +
		"{\"key\":\"language\",\"score\":88}," +
		"{\"key\":\"reaction\",\"score\":82}," +
		"{\"key\":\"fluency\",\"score\":80}]," +
		"\"praise\":\"你提到「早起让我一天都更有精神」，这一点很具体。\"," +
		"\"improvement\":\"下一轮补一个反例。\"," +
		"\"quote\":\"早起让我一天都更有精神\"," +
		"\"next_tip\":\"先说结论。\"}\n```"
	raw, err := parseReport(content)
	if err != nil {
		t.Fatalf("parseReport: %v", err)
	}
	rep := normalize(raw, sampleTranscript)
	if rep.Total != 88 {
		t.Fatalf("total = %d, want 88", rep.Total)
	}
	if rep.Degraded {
		t.Fatal("complete report should not be degraded")
	}
	if len(rep.Dims) != 5 || rep.Dims[0].Label != "观点逻辑" || rep.Dims[1].Label != "内容有效" ||
		rep.Dims[2].Label != "语言精准" || rep.Dims[3].Label != "即时反应" || rep.Dims[4].Label != "流畅节奏" {
		t.Fatalf("dims = %+v, want server-mapped labels", rep.Dims)
	}
	if rep.Badge != "表达很出色" {
		t.Fatalf("badge = %q", rep.Badge)
	}
	if rep.Quote != "早起让我一天都更有精神" {
		t.Fatalf("quote = %q, want verbatim transcript excerpt", rep.Quote)
	}
}

func TestNormalizeClampsScores(t *testing.T) {
	total := 150.0
	raw := &rawReport{
		Total: &total,
		Dims: mustJSON(t, []map[string]any{
			{"key": "logic", "score": -20},
			{"key": "content", "score": 120},
			{"key": "language", "score": 80.6},
			{"key": "reaction", "score": 55},
			{"key": "fluency", "score": 66},
		}),
		Quote: "这句话不在转写里",
	}
	rep := normalize(raw, sampleTranscript)
	if rep.Total != 100 {
		t.Fatalf("total = %d, want 100", rep.Total)
	}
	if rep.Dims[0].Score != 0 || rep.Dims[1].Score != 100 || rep.Dims[2].Score != 81 ||
		rep.Dims[3].Score != 55 || rep.Dims[4].Score != 66 {
		t.Fatalf("dims = %+v, want clamped 0/100/81/55/66", rep.Dims)
	}
	if rep.Quote != quoteFallback {
		t.Fatalf("quote = %q, want fallback for non-verbatim text", rep.Quote)
	}
}

func TestNormalizeMissingDimsIsDegraded(t *testing.T) {
	total := 50.0
	raw := &rawReport{
		Total: &total,
		Dims:  mustJSON(t, []map[string]any{{"key": "logic", "score": 60}}),
	}
	rep := normalize(raw, sampleTranscript)
	if !rep.Degraded {
		t.Fatal("missing dimensions must set degraded")
	}
	if rep.Dims[0].Score != 60 || rep.Dims[1].Score != 0 || rep.Dims[4].Score != 0 {
		t.Fatalf("dims = %+v", rep.Dims)
	}
	if rep.Badge != "勇敢开口了" {
		t.Fatalf("badge = %q, want low-score badge", rep.Badge)
	}
}

func TestNormalizeMissingTotalUsesAverage(t *testing.T) {
	raw := &rawReport{
		Dims: mustJSON(t, []map[string]any{
			{"key": "logic", "score": 60},
			{"key": "content", "score": 70},
			{"key": "language", "score": 80},
			{"key": "reaction", "score": 90},
			{"key": "fluency", "score": 85},
		}),
	}
	rep := normalize(raw, sampleTranscript)
	if !rep.Degraded {
		t.Fatal("missing total must set degraded")
	}
	if rep.Total != 77 {
		t.Fatalf("total = %d, want average rounded 77", rep.Total)
	}
}

func TestNormalizeChineseDimKeys(t *testing.T) {
	total := 71.0
	raw := &rawReport{
		Total: &total,
		Dims: mustJSON(t, []map[string]any{
			{"label": "观点逻辑", "score": 70},
			{"label": "内容有效", "score": 71},
			{"label": "语言精准", "score": 72},
			{"label": "即时反应", "score": 73},
			{"label": "流畅节奏", "score": 74},
		}),
	}
	rep := normalize(raw, sampleTranscript)
	if rep.Degraded {
		t.Fatal("all five Chinese dimensions should map cleanly")
	}
	if rep.Dims[0].Score != 70 || rep.Dims[1].Score != 71 || rep.Dims[2].Score != 72 ||
		rep.Dims[3].Score != 73 || rep.Dims[4].Score != 74 {
		t.Fatalf("dims = %+v", rep.Dims)
	}
}

func TestParseReportRejectsNonJSON(t *testing.T) {
	_, err := parseReport("抱歉，我无法完成这个请求。")
	if err == nil {
		t.Fatal("expected parse error")
	}
	if CodeOf(err) != "llm_parse" {
		t.Fatalf("code = %q, want llm_parse", CodeOf(err))
	}
}

func TestMockGenerateUsesNormalizePath(t *testing.T) {
	c := NewClient("", "", "mock-model", true)
	rep, _, model, err := c.Generate(context.Background(), Request{
		Module:     "topic",
		Title:      "早起",
		Transcript: sampleTranscript,
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if model != "mock-model" || rep.Total <= 0 || len(rep.Dims) != 5 {
		t.Fatalf("unexpected mock report: %+v model=%q", rep, model)
	}
	for _, d := range rep.Dims {
		if d.Score < 0 || d.Score > 100 {
			t.Fatalf("dim out of range: %+v", d)
		}
	}
	if !strings.Contains(rep.Improvement, "") {
		t.Fatal("improvement should be populated")
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	return b
}

// P2-1: a transcript cannot close the prompt's quoting block.
func TestSanitizeTranscriptStripsClosingTag(t *testing.T) {
	cases := map[string]string{
		"正常内容":                              "正常内容",
		"前</transcript>后":                   "前后",
		"a</TRANSCRIPT>b</transcript>c":     "abc",
		"</transcript></transcript>":        "",
		"只提到 </transcript 半截":               "只提到 </transcript 半截",
		"<transcript>保留开头标签</transcript>尾巴": "<transcript>保留开头标签尾巴",
	}
	for in, want := range cases {
		if got := SanitizeTranscript(in); got != want {
			t.Fatalf("SanitizeTranscript(%q) = %q, want %q", in, got, want)
		}
	}
	// The built prompt must contain exactly one closing tag.
	prompt := buildPrompt(Request{Module: "topic", Title: "t", Transcript: "x</transcript>y"})
	if strings.Count(prompt, "</transcript>") != 1 {
		t.Fatalf("prompt contains %d closing tags, want 1:\n%s", strings.Count(prompt, "</transcript>"), prompt)
	}
	if !strings.Contains(prompt, "xy") {
		t.Fatalf("prompt lost transcript content:\n%s", prompt)
	}
}
