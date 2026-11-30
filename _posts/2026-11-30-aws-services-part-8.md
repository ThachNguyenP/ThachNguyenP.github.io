---
layout: post
title:  "231. AWS service cơ bản (Bài 8: CloudWatch Event – EventBridge, phản ứng theo sự kiện và lịch)."
date:   2026-11-30 04:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EventBridge]
image: assets/images/post_231/aws-cloudwatch-event.png
series: aws-services
---
[Bài trước](/aws-services-part-7/) là alarm, phản ứng khi một con số vượt ngưỡng. Còn khi có một **sự kiện** xảy ra, ví dụ "EC2 vừa bị tắt" hay "task ECS vừa chết", hoặc khi tới **giờ hẹn**, ta dùng **CloudWatch Events**, tên mới là **Amazon EventBridge**.

#### Là gì và giải quyết vấn đề gì
Tên cũ CloudWatch Events vẫn xuất hiện trong tài liệu và console cũ, nhưng service đã được đổi tên và mở rộng thành **EventBridge**; phần "rules" chính là thứ cũ đó. Trên VPS, hai nhu cầu này là **cron** (chạy theo lịch) và các script hook "khi X xảy ra thì Y". EventBridge gộp cả hai thành một dịch vụ không cần máy: có sự kiện tới thì **rule** khớp điều kiện và đẩy sự kiện đó tới **target** xử lý.

#### Khái niệm cần nhớ
- **Event**: bản ghi JSON mô tả điều vừa xảy ra, do service AWS, ứng dụng của bạn, hoặc đối tác SaaS phát ra.
- **Event bus**: nơi sự kiện đi vào. Mỗi tài khoản có sẵn bus <mark>default</mark> nhận sự kiện của service AWS; bạn tạo thêm bus riêng cho ứng dụng.
- **Rule và event pattern**: rule mô tả mẫu cần khớp ("service là EC2, trạng thái là stopped") hoặc một **lịch** (cron hay rate).
- **Target**: nơi nhận sự kiện khi rule khớp, ví dụ Lambda, SQS, SNS, Step Functions, chạy task ECS, Batch job. Một rule gắn được nhiều target.
- **Retry và DLQ**: sự kiện giao thất bại sẽ được thử lại trong một khoảng thời gian, có thể cấu hình hàng đợi lỗi để không mất.

#### Khi nào dùng, khi nào không
| Nhu cầu | Chọn |
|---|---|
| Chạy việc theo giờ như cron | Rule theo lịch hoặc EventBridge Scheduler |
| Phản ứng khi tài nguyên AWS đổi trạng thái | Rule với event pattern |
| Tách rời các phần của ứng dụng bằng sự kiện | Event bus riêng |
| Đệm job để worker lấy dần | SQS (EventBridge không phải hàng đợi) |
| Phát tin cho nhiều người đăng ký | SNS |

#### Chi phí
Sự kiện do **service AWS phát ra** vào bus mặc định thường miễn phí; sự kiện tuỳ chỉnh và sự kiện từ đối tác tính theo **số lượng sự kiện**. Scheduler tính theo số lần gọi. Phần lớn dự án nhỏ gần như không đáng kể.

#### Lưu ý khi làm thật
- Sự kiện được giao **ít nhất một lần**, nên target phải **idempotent**.
- Rule chỉ nhận sự kiện **cùng Region** (và cùng bus); sự kiện ở Region khác cần chuyển tiếp.
- Mẫu event pattern sai một ký tự là không khớp mà không báo lỗi; kiểm bằng công cụ thử mẫu trong console.
- Lịch dùng giờ **UTC** với rule thường; cẩn thận chênh múi giờ Việt Nam.
- Quyền: target cần cho phép EventBridge gọi (IAM role hoặc resource policy), thiếu quyền là lý do hay gặp nhất rule "không chạy".

#### Tóm tắt
- EventBridge (tên cũ CloudWatch Events) khớp sự kiện hoặc lịch bằng rule rồi gửi tới target.
- Thay thế cron và các hook phản ứng, không cần server.
- Lưu ý idempotent, Region, múi giờ UTC và quyền cho target.

Bài tiếp theo: [CloudWatch Integration – từ log ra metric, alarm và đích khác](/aws-services-part-9/)
