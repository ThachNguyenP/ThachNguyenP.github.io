---
layout: post
title:  "230. AWS service cơ bản (Bài 7: CloudWatch Alarm – cảnh báo khi hệ thống bất thường)."
date:   2026-11-30 04:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudWatch]
image: assets/images/post_230/aws-cloudwatch-alarm.png
series: aws-services
---
[Bài trước](/aws-services-part-6/) là CloudTrail, nhật ký hành động. Giờ sang phía vận hành: làm sao biết hệ thống đang có vấn đề **trước khi** khách hàng gọi điện. Đó là việc của **CloudWatch Alarm**.

#### Là gì và giải quyết vấn đề gì
Trên VPS tôi từng dùng Nagios hoặc tự viết script kiểm tra CPU rồi gửi mail. **CloudWatch** thu thập sẵn các **metric** (CPU, số request, độ trễ, độ dài hàng đợi...) của hầu hết service AWS. **Alarm** theo dõi một metric và khi nó vượt ngưỡng đủ lâu thì **làm gì đó**: gửi thông báo, tăng số server, hoặc kích hoạt một hành động khác.

#### Khái niệm cần nhớ
- **Metric**: chuỗi số theo thời gian, thuộc một **namespace** và có **dimension** (ví dụ CPU của đúng một instance).
- **Ngưỡng, Period, Evaluation periods**: alarm so sánh số liệu với <mark>Threshold</mark> theo từng <mark>Period</mark>; cần vi phạm trong bao nhiêu chu kỳ (<mark>Datapoints to alarm</mark>) mới đổi trạng thái, để tránh báo giật.
- **Ba trạng thái**: <mark>OK</mark>, <mark>ALARM</mark>, <mark>INSUFFICIENT_DATA</mark> (chưa đủ dữ liệu).
- **Action**: thường là gửi tới **SNS** (mail, SMS, chat), hoặc kích hoạt **Auto Scaling**, hành động EC2.
- **Treat missing data**: quy ước khi metric không có số liệu, coi là tốt, xấu, hay bỏ qua. Quan trọng với metric chỉ phát sinh khi có sự kiện.
- **Composite alarm**: gộp nhiều alarm bằng AND/OR để giảm báo nhiễu.

#### Khi nào dùng, khi nào không
Alarm hợp với tín hiệu **đo được bằng số** và có ngưỡng rõ: CPU cao, lỗi 5xx tăng, DLQ có message, chi phí vượt mức. Không hợp với việc cần đọc ngữ cảnh phức tạp trong log (khi đó dùng metric filter, bài sau) hoặc phản ứng với sự kiện đơn lẻ (dùng EventBridge).

| Cần | Chọn |
|---|---|
| "CPU > 80% trong 10 phút" | Alarm |
| "Có instance vừa bị stop" | EventBridge rule |
| "Log xuất hiện chữ ERROR" | Metric filter + Alarm |

#### Chi phí
Tính theo **số alarm mỗi tháng**, giá khác nhau giữa loại thường, độ phân giải cao và composite. Metric mặc định của service AWS thường miễn phí, **custom metric** tự đẩy lên thì tính tiền. Ít alarm có ý nghĩa tốt hơn nhiều alarm rác.

#### Lưu ý khi làm thật
- Chọn ngưỡng và số chu kỳ cẩn thận, báo nhiễu quá nhiều khiến mọi người **bỏ qua** cảnh báo.
- Alarm không có action thì chỉ đổi màu trong console, nhớ gắn SNS và **xác nhận subscription** (email phải bấm confirm).
- Metric nhiều dimension: alarm chỉ khớp đúng bộ dimension bạn chọn.
- Alarm theo Region; cảnh báo chi phí (billing) nằm ở <mark>us-east-1</mark>.
- Báo "ổn lại" (action khi trở về OK) cũng nên có, để biết sự cố đã qua.

#### Tóm tắt
- CloudWatch Alarm theo dõi một metric và đổi trạng thái OK/ALARM/INSUFFICIENT_DATA khi vượt ngưỡng.
- Action phổ biến: gửi SNS hoặc kích hoạt scaling.
- Điều chỉnh ngưỡng và cách xử lý dữ liệu thiếu để cảnh báo ít mà đúng.

Bài tiếp theo: [CloudWatch Event (EventBridge) – phản ứng theo sự kiện và lịch](/aws-services-part-8/)
