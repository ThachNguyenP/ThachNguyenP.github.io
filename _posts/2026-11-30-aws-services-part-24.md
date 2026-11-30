---
layout: post
title:  "247. AWS service cơ bản (Bài 24: IAM Role – cấp quyền cho dịch vụ mà không cần mật khẩu)."
date:   2026-11-30 06:50:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM]
image: assets/images/post_247/aws-iam-role.png
series: aws-services
---
[Bài trước](/aws-services-part-23/) mình đã gặp <mark>IAM role</mark> như thứ mà GitHub Actions assume. Giờ nhìn kỹ hơn về chính nó, vì gần như mọi thứ trên AWS đều xoay quanh role.

#### Là gì và giải quyết vấn đề gì
Trên VPS, khi ứng dụng cần truy cập một dịch vụ khác, tôi thường nhét khóa vào file cấu hình hoặc biến môi trường. Trên AWS cách đúng là **không đưa khóa cho ứng dụng**. Thay vào đó ta gắn cho tài nguyên (task ECS, hàm Lambda, máy EC2) một <mark>IAM role</mark>: một "danh tính" có quyền nhất định mà không có mật khẩu hay khóa cố định. Khi chạy, tài nguyên nhận credential tạm tự động, tự hết hạn và tự gia hạn. SDK của AWS tự lấy, code không phải biết.

#### Khái niệm cần nhớ
- <mark>Trust policy</mark>: trả lời câu hỏi "**ai** được phép assume role này". Ví dụ: dịch vụ ECS tasks, dịch vụ Lambda, một tài khoản khác, hoặc một OIDC provider.
- <mark>Permission policy</mark>: trả lời "role này **được làm gì**". Là danh sách hành động trên tài nguyên cụ thể.
- <mark>Assume role</mark>: hành động nhận credential tạm của role thông qua STS.
- <mark>Instance profile</mark>: lớp bọc để gắn role vào máy EC2.
- <mark>Service-linked role</mark>: role do chính dịch vụ AWS tạo và quản lý cho nó, bạn thường không sửa.

Phân biệt với <mark>IAM user</mark>:

| | IAM user | IAM role |
|---|---|---|
| Credential | Mật khẩu, access key dài hạn | Credential tạm, tự xoay |
| Dành cho | Người (hoặc hệ thống cũ) | Dịch vụ, ứng dụng, người dùng tạm thời, CI/CD |
| Rủi ro | Khóa bị lộ, quên xoay | Thấp hơn nhiều |

#### Khi nào dùng, khi nào không
**Dùng** gần như mọi lúc: task ECS cần đọc S3, Lambda cần ghi DynamoDB, EC2 cần lấy tham số cấu hình, truy cập chéo giữa các tài khoản AWS, pipeline CI/CD. Nguyên tắc: có thể dùng role thì đừng dùng access key.

**Hạn chế** tạo IAM user với khóa dài hạn; chỉ dùng khi bắt buộc, ví dụ hệ thống bên ngoài không hỗ trợ cách nào khác, và khi đó phải giới hạn quyền thật chặt.

#### Chi phí
IAM, bao gồm role và policy, không tính phí. Chi phí nằm ở tài nguyên mà role cho phép sử dụng.

#### Lưu ý khi làm thật
- **Quyền tối thiểu**: tránh gắn quyền "mọi hành động trên mọi tài nguyên". Bắt đầu hẹp, thiếu quyền thì báo lỗi rõ ràng, rồi bổ sung từng bước.
- Với ECS, nhớ hai role khác nhau: một cho ECS kéo image và đẩy log, một cho code của bạn. Gắn nhầm là lỗi kinh điển.
- Trust policy quá rộng (cho phép cả một tài khoản hoặc mọi người) là lỗ hổng nghiêm trọng; luôn chỉ rõ đối tượng được tin.
- Thay đổi policy có thể mất vài giây để có hiệu lực; lỗi "access denied" ngay sau khi sửa chưa chắc là sửa sai.
- Dùng công cụ phân tích quyền của IAM để tìm quyền thừa, thay vì đoán.

#### Tóm tắt
- <mark>IAM role</mark> là danh tính có quyền nhưng không có khóa cố định, cấp credential tạm cho dịch vụ và ứng dụng.
- Hai phần phải tách bạch: trust policy (ai assume) và permission policy (được làm gì).
- Ưu tiên role thay cho access key, và luôn theo quyền tối thiểu.

Bài tiếp theo: [KMS](/aws-services-part-25/)
