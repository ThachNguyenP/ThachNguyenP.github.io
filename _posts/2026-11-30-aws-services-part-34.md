---
layout: post
title:  "257. AWS service cơ bản (Bài 34: SES – gửi email hàng loạt giá rẻ)."
date:   2026-11-30 08:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, SES]
image: assets/images/post_257/aws-ses.png
series: aws-services
---
[Bài trước](/aws-services-part-33/) là Security Group. Bài này là chuyện gửi email từ ứng dụng với **SES**.

#### Là gì và giải quyết vấn đề gì
Tự dựng mail server trên VPS để gửi email giao dịch (xác nhận đăng ký, quên mật khẩu, hoá đơn) nghe thì dễ, nhưng thực tế rất phiền: IP bị đưa vào danh sách đen, mail rơi vào spam, phải tự cấu hình SPF, DKIM, theo dõi bounce. <mark>SES</mark> (Simple Email Service) là dịch vụ gửi email của AWS: bạn gọi API hoặc dùng SMTP, SES lo phần phân phối và uy tín IP.

Nó hợp cho **email giao dịch** và cả email marketing có kiểm soát. Nó không phải hộp thư để người ta đọc (đó là việc của Gmail hay Workmail), dù SES có thể nhận mail đến và chuyển cho S3 hoặc Lambda xử lý.

#### Khái niệm cần nhớ
- **Identity**: thứ bạn được phép gửi từ đó, là một **địa chỉ email** hoặc cả một **tên miền**. Chưa xác minh identity thì không gửi được.
- **DKIM, SPF, DMARC**: các cơ chế chứng minh email đúng là từ bạn. Xác minh tên miền với <mark>Easy DKIM</mark> sẽ cho bạn các bản ghi DNS để thêm vào, dễ nhất là qua Route 53.
- **Sandbox**: tài khoản SES mới nằm trong chế độ sandbox, chỉ gửi được tới địa chỉ đã xác minh và có hạn mức thấp. Phải **xin ra khỏi sandbox** (production access) trước khi gửi cho người dùng thật.
- **Bounce và complaint**: bounce là mail không tới được, complaint là người nhận bấm "báo spam". Hai tỷ lệ này quyết định danh tiếng tài khoản.
- **Configuration set và suppression list**: theo dõi sự kiện gửi (qua SNS hoặc CloudWatch) và tự chặn địa chỉ từng bounce.

#### Khi nào dùng, khi nào không
| Tình huống | Gợi ý |
|---|---|
| Email giao dịch từ ứng dụng trên AWS | SES là lựa chọn rất tự nhiên |
| Gửi số lượng lớn, giá thấp | SES thường rẻ nhất |
| Cần giao diện thiết kế campaign, quản lý danh sách đẹp | Dùng công cụ marketing chuyên dụng, hoặc SES làm bên dưới |
| Cần hộp thư cho nhân viên | Không phải việc của SES |

#### Chi phí
Tính theo **số email gửi** (mỗi nghìn email) và **dung lượng đính kèm**; email nhận cũng có phí nhỏ. Thêm tuỳ chọn trả phí như IP riêng (<mark>dedicated IP</mark>) và các tính năng đánh giá uy tín nâng cao. Nhìn chung mức giá trên mỗi email thấp hơn nhiều so với đa số dịch vụ gửi mail thương mại, nên đây là lý do chính người ta chọn SES.

#### Lưu ý khi làm thật
- **Xin thoát sandbox sớm**, vì nó cần vài ngày xét duyệt, đừng để tới ngày ra mắt.
- Cấu hình đủ SPF, DKIM, DMARC cho tên miền. Thiếu là mail dễ vào spam.
- **Xử lý bounce và complaint**: nối sự kiện sang SNS rồi SQS hoặc Lambda để tự gỡ địa chỉ hỏng khỏi danh sách. Tỷ lệ bounce cao quá có thể khiến AWS tạm dừng tài khoản.
- SES là dịch vụ theo **Region**: identity đã xác minh ở Region này không dùng được ở Region khác.
- Gửi với địa chỉ From dùng đúng tên miền đã xác minh, đừng giả mạo.
- Cổng SMTP mặc định 25 thường bị chặn từ EC2; hãy dùng cổng khác do SES hỗ trợ hoặc gọi API.

#### Tóm tắt
- <mark>SES</mark> gửi email giao dịch và hàng loạt, rẻ và đáng tin nếu cấu hình xác thực đúng.
- Việc đầu tiên: xác minh tên miền và xin ra khỏi sandbox.
- Theo dõi bounce, complaint để giữ danh tiếng gửi mail.

Bài tiếp theo: [SNS](/aws-services-part-35/)
