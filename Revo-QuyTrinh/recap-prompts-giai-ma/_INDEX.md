# 28 prompt Recap của RecapVid (đã giải mã từ .enc)

Giải mã từ container RVP1 (XOR-stream + SHA256, key chôn trong app.dll). Đây là các
prompt điều khiển Gemini để "làm lại" (recap) video có sẵn. Biến `{...}` do app điền.

## Master Gem (system prompt dán vào tab "Chỉ dẫn" của Gemini Gem)
| File | Vai trò |
|---|---|
| `master-gem.txt` | Bản gọn 2 bước (nhớ cốt truyện → xuất SRT theo timeline) |
| `master-gem-v2.txt` | Bản 8 giai đoạn gộp |
| `master-gem-snowball.txt` | Flow snowball 3+ giai đoạn, đa thể loại/ngôn ngữ (24k ký tự) |
| `master-gem-single.txt` / `.src.txt` | Cinematic frame-anchored recap, 1 video |
| `master-gem-series.txt` / `.src.txt` | Recap nhiều tập, nhớ xuyên tập |
| `master-gem-v3-gemini-driven.txt` | Mode để Gemini tự chọn cảnh |

## Prompt lệnh per-stage (app bơm lần lượt vào Gem)
| File | Giai đoạn |
|---|---|
| `snowball-stage1.txt` | GĐ1: xem từng phần video → Sổ tay nhân vật + Từ điển cốt truyện (mm:ss) |
| `snowball-stage2.txt` | GĐ2: gộp sổ tay các phần → Sổ tay chốt hạ |
| `mapping-log-recap.txt` | GĐ3: tra Mapping Log (block→giây gốc), viết review theo block, chống flash-forward |
| `snowball-stage4-polish.txt` | GĐ4: kể lại review liền mạch, chống bệnh "cụm phân từ + phẩy" |
| `find-hook.txt` | Chọn cảnh cao trào làm hook, trả JSON |
| `gemini-driven-recap.txt` | Mode Gemini tự chọn cảnh, SRT anchor [SRC start-end] |

## Nhánh chunk / series (nhớ xuyên chunk & tập)
`chunk-summary`, `chunk-progressive`, `chunk-final`, `chunk-context-anchor`,
`interleaved-srt`, `interleaved-source`, `episode-summary`,
`series-context`, `series-summary-from-profile`, `series-summary-update`

## Meta / JSON nhân vật
`character-listing(+single/series)`, `character-profile-proxy`

> Dùng để THAM KHẢO cách viết prompt recap. Logic điều phối (điền biến, Selenium lái
> Gemini) nằm trong app.dll biên dịch — chỉ có prompt là đọc được.
