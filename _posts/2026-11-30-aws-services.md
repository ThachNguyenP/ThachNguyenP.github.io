---
layout: post
title:  "229. AWS service cơ bản (Bài 1: ACM – chứng chỉ HTTPS miễn phí)."
date:   2026-11-30 09:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ACM]
image: assets/images/post_229/aws-acm.png
---
Đây là series mới: **AWS service cơ bản**. Khác với series thực hành [AWS cho người mới](/aws/) đi theo một dự án từ đầu đến cuối, series này giới thiệu từng service hay gặp khi dựng hạ tầng thật, **mỗi bài một service**. Không code, không lệnh, đọc xong bạn biết service đó là gì, giải quyết vấn đề gì và dùng vào lúc nào. Bắt đầu với thứ ai làm web cũng đụng tới: chứng chỉ HTTPS.

#### Là gì và giải quyết vấn đề gì
Ngày xưa trên VPS, tôi xin chứng chỉ Let's Encrypt, cài certbot, đặt cron gia hạn, rồi một đêm cron hỏng và web báo "không an toàn". **ACM** (AWS Certificate Manager) là dịch vụ cấp và quản lý chứng chỉ TLS/SSL cho bạn. Chứng chỉ **public** do ACM cấp là **miễn phí**, và **tự gia hạn** nếu bạn xác thực bằng DNS. Bạn không phải giữ file chứng chỉ hay khoá riêng ở đâu cả.

#### Khái niệm cần nhớ
- **Certificate**: chứng chỉ cho một hoặc nhiều tên miền, có thể dùng ký tự đại diện như <mark>*.example.com</mark>.
- **DNS validation**: ACM đưa cho bạn một bản ghi <mark>CNAME</mark>, bạn thêm vào DNS để chứng minh sở hữu tên miền. Nếu dùng <mark>Route 53</mark> thì bấm một nút là xong. Giữ bản ghi này thì chứng chỉ gia hạn tự động mãi.
- **Email validation**: cách xác thực qua email, kém tiện hơn vì gia hạn có thể cần người bấm. Nên ưu tiên DNS.
- **Tích hợp service**: chứng chỉ gắn trực tiếp vào <mark>ALB</mark>, <mark>CloudFront</mark>, <mark>API Gateway</mark>. Khoá riêng nằm trong AWS, **chứng chỉ public của ACM không export ra được**.
- **Theo Region**: chứng chỉ thuộc một Region. Riêng chứng chỉ cho <mark>CloudFront</mark> phải tạo ở <mark>us-east-1</mark>.

#### Khi nào dùng, khi nào không
| Tình huống | Chọn |
|---|---|
| HTTPS cho ALB, CloudFront, API Gateway | ACM, đúng chỗ của nó |
| Cần file chứng chỉ để cài thẳng lên Nginx trên EC2 | Không dùng ACM public; dùng Let's Encrypt hoặc chứng chỉ mua |
| Chứng chỉ riêng cho hệ thống nội bộ | ACM Private CA (có tính phí riêng) |

Nói gọn: nếu traffic đi qua một service của AWS có hỗ trợ ACM thì dùng ACM, đừng tự quản chứng chỉ.

#### Chi phí
Chứng chỉ public gắn vào các service tích hợp thì **không tốn tiền**. Bạn chỉ trả cho service đi kèm (ALB, CloudFront). Phần tính phí là **Private CA** và chứng chỉ private, dùng cho nhu cầu nội bộ.

#### Lưu ý khi làm thật
- **Xoá bản ghi CNAME xác thực** là cách nhanh nhất để chứng chỉ không gia hạn được. Đừng dọn DNS mà không đọc kỹ.
- Chứng chỉ chưa xác thực xong sẽ ở trạng thái **Pending validation**, không gắn được vào đâu.
- Tạo chứng chỉ sai Region là lỗi kinh điển: ALB ở Singapore nhưng chứng chỉ ở Virginia thì ALB không thấy nó.
- Chứng chỉ đang được dùng thì không xoá được, phải gỡ khỏi service trước.
- Cho CloudFront, nhớ **us-east-1**, còn ALB thì cùng Region với ALB.

#### Tóm tắt
- ACM cấp chứng chỉ HTTPS public **miễn phí** và **tự gia hạn** khi xác thực bằng DNS.
- Chỉ gắn được vào service tích hợp (ALB, CloudFront, API Gateway), không export chứng chỉ public.
- Nhớ hai bẫy: giữ bản ghi CNAME xác thực, và đúng Region (CloudFront là us-east-1).

Bài tiếp theo: [ALB – cân bằng tải tầng ứng dụng](/aws-services-part-2/)
