---
layout: post
title:  "248. AWS service cơ bản (Bài 25: KMS – quản lý khóa mã hóa cho dữ liệu)."
date:   2026-11-30 07:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, KMS]
image: assets/images/post_248/aws-kms.png
series: aws-services
---
[Bài trước](/aws-services-part-24/) nói về quyền truy cập. Quyền là lớp bảo vệ thứ nhất; mã hóa là lớp thứ hai: dù ai đó lấy được dữ liệu thô, không có khóa thì cũng không đọc được.

#### Là gì và giải quyết vấn đề gì
Hồi tự quản server, tôi mã hóa dữ liệu bằng khóa lưu ở đâu đó trên chính máy ấy, tức là cất chìa khóa ngay cạnh cái két. <mark>KMS</mark> (Key Management Service) là dịch vụ quản lý khóa mã hóa: khóa được tạo và lưu trong phần cứng bảo mật của AWS, **không bao giờ rời ra ngoài ở dạng rõ**. Bạn không cầm khóa, bạn chỉ xin KMS mã hóa hoặc giải mã giúp, và mọi lần dùng đều được ghi lại trong CloudTrail để kiểm tra.

Nhiều dịch vụ (S3, RDS, EBS, Parameter Store, Secrets Manager...) tích hợp sẵn với KMS: bạn chỉ bật tùy chọn mã hóa và chọn khóa.

#### Khái niệm cần nhớ
- <mark>KMS key</mark> (trước đây gọi là CMK): đối tượng khóa trong KMS.
- <mark>AWS managed key</mark> và <mark>customer managed key</mark>: loại đầu AWS tự tạo cho từng dịch vụ, bạn gần như không chỉnh được. Loại sau do bạn tạo, tự định quyền, bật xoay khóa, tắt hoặc xóa.
- <mark>Key policy</mark>: chính sách gắn trực tiếp vào khóa, quyết định ai dùng và quản trị khóa. Khác phần lớn tài nguyên khác, quyền với KMS key phải được key policy cho phép (trực tiếp hoặc thông qua việc ủy quyền cho IAM).
- <mark>Envelope encryption</mark>: KMS không mã hóa trực tiếp lượng dữ liệu lớn. Nó sinh một khóa dữ liệu (data key); khóa dữ liệu mã hóa dữ liệu, còn KMS key mã hóa khóa dữ liệu. Đây là cách các dịch vụ AWS thường làm phía sau.
- <mark>Alias</mark>: tên dễ nhớ trỏ tới khóa, để code không gắn chặt với ID khóa.

| | AWS managed key | Customer managed key |
|---|---|---|
| Ai kiểm soát chính sách | AWS | Bạn |
| Chia sẻ chéo tài khoản | Khó | Được |
| Chi phí | Thường không tính phí tháng cho khóa | Có phí khóa và phí theo lượt gọi |

#### Khi nào dùng, khi nào không
**Dùng** khi cần chứng minh tuân thủ (dữ liệu nhạy cảm, tài chính, y tế), muốn kiểm soát ai giải mã được, cần chia sẻ dữ liệu mã hóa giữa các tài khoản, hoặc cần nhật ký truy cập khóa.

**Không cần** customer managed key nếu mã hóa mặc định của dịch vụ là đủ. Nhiều dịch vụ đã mã hóa mặc định, và thêm khóa riêng chỉ làm phức tạp.

#### Chi phí
Mô hình chung: customer managed key tính phí theo khóa mỗi tháng, cộng phí theo số lượt gọi API mã hóa hoặc giải mã. AWS managed key thường không phí cho khóa nhưng vẫn có phí theo lượt dùng ở mức nhất định. Dịch vụ gọi KMS rất nhiều (ví dụ đọc S3 khối lượng lớn) có thể làm phí lượt gọi tăng đáng kể, nên xem kỹ trước khi bật.

#### Lưu ý khi làm thật
- **Xóa khóa là mất dữ liệu vĩnh viễn**. KMS bắt buộc có thời gian chờ trước khi xóa, hãy tận dụng nó và đừng xóa khi chưa chắc không còn thứ gì dùng khóa đó.
- Key policy sai có thể khiến chính bạn bị khóa ngoài; luôn giữ lại một quyền quản trị rõ ràng.
- Lỗi "access denied" khi đọc dữ liệu thường không phải thiếu quyền S3 mà là thiếu quyền giải mã trên khóa.
- Khóa thuộc về một Region; dữ liệu sao chép sang Region khác cần tính chuyện khóa ở đó.
- Bật xoay khóa tự động cho customer managed key để giảm rủi ro dài hạn.

#### Tóm tắt
- <mark>KMS</mark> giữ khóa mã hóa an toàn, bạn chỉ nhờ nó mã hóa hoặc giải mã chứ không cầm khóa.
- Dùng AWS managed key cho nhu cầu cơ bản, customer managed key khi cần kiểm soát và chia sẻ.
- Quyền dùng khóa nằm ở key policy; xóa khóa nghĩa là mất dữ liệu.

Bài tiếp theo: [Lambda](/aws-services-part-26/)
