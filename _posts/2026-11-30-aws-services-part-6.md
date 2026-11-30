---
layout: post
title:  "229. AWS service cơ bản (Bài 6: CloudTrail – nhật ký ai làm gì trên AWS)."
date:   2026-11-30 03:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudTrail]
image: assets/images/post_229/aws-cloudtrail.png
series: aws-services
---
[Bài trước](/aws-services-part-5/) nói về phân phối nội dung. Bài này đổi sang một chủ đề ít hào nhoáng nhưng cứu bạn khi có chuyện: **ai đã làm gì** trong tài khoản AWS.

#### Là gì và giải quyết vấn đề gì
Một sáng nọ security group bị mở toang, hoặc một bucket biến mất, và cả team nhìn nhau. Trên VPS bạn còn có <mark>auth.log</mark> và lịch sử shell; trên AWS, câu trả lời nằm ở **CloudTrail**. Nó ghi lại **mọi lệnh gọi API** vào tài khoản (qua console, CLI, SDK hay service khác): ai gọi, từ IP nào, lúc nào, gọi gì, thành công hay bị từ chối.

#### Khái niệm cần nhớ
- **Event**: một bản ghi cho một lệnh gọi API, có danh tính người gọi (user hoặc role), thời gian, IP nguồn, tham số.
- **Management events**: thao tác điều khiển tài nguyên (tạo EC2, đổi policy IAM). Được ghi mặc định.
- **Data events**: thao tác trên dữ liệu (đọc/ghi từng object S3, gọi Lambda). **Không bật mặc định**, khối lượng lớn nên tính phí riêng.
- **Event history**: xem nhanh các management event gần đây (khoảng 90 ngày) ngay trong console, không cần cấu hình.
- **Trail**: cấu hình ghi sự kiện vào **S3** để lưu lâu dài, tuỳ chọn gửi sang CloudWatch Logs. Nên tạo trail **cho mọi Region**.
- **Log file validation**: tạo chữ ký để chứng minh file log không bị sửa.

#### Khi nào dùng, khi nào không
CloudTrail nên bật **ở mọi tài khoản**, không có chuyện "không cần". Phân biệt với hai bạn dễ lẫn:

| Service | Trả lời câu hỏi |
|---|---|
| **CloudTrail** | Ai đã gọi API gì? (audit) |
| **CloudWatch** | Hệ thống đang chạy thế nào? (metric, log ứng dụng) |
| **AWS Config** | Cấu hình tài nguyên đã thay đổi ra sao theo thời gian? |

#### Chi phí
Một bản management event đầu tiên mỗi Region thường được cung cấp miễn phí; các trail thêm và **data events** thì tính theo số sự kiện. Cộng thêm tiền lưu S3. Bật data events cho bucket nhiều traffic có thể bất ngờ về hoá đơn, nên chọn lọc.

#### Lưu ý khi làm thật
- Event history chỉ giữ ngắn; muốn điều tra về sau phải có **trail ghi ra S3**.
- Bucket log nên **tách tài khoản hoặc khoá chặt** quyền xoá, vì kẻ tấn công thường xoá dấu vết đầu tiên.
- Kết hợp **CloudWatch Alarm** hoặc **EventBridge** để báo ngay các việc nhạy cảm (đăng nhập root, đổi policy, tắt CloudTrail).
- Log có độ trễ vài phút, không phải thời gian thực tuyệt đối.
- Nhớ ghi cả Region ít dùng: kẻ xấu thích dựng máy đào coin ở Region bạn không nhìn.

#### Tóm tắt
- CloudTrail ghi lại mọi lệnh gọi API: ai, lúc nào, từ đâu, làm gì.
- Management event có mặc định; data event phải bật và tốn phí; muốn lưu lâu hãy tạo trail ra S3.
- Bảo vệ bucket log và đặt cảnh báo cho các hành động nhạy cảm.

Bài tiếp theo: [CloudWatch Alarm – cảnh báo khi hệ thống bất thường](/aws-services-part-7/)
