---
layout: post
title:  "246. AWS service cơ bản (Bài 23: IAM OIDC – GitHub Actions vào AWS không cần access key)."
date:   2026-11-30 06:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, IAM]
image: assets/images/post_246/aws-iam-oidc.png
series: aws-services
---
[Bài trước](/aws-services-part-22/) nói về co giãn. Bài này chuyển sang một chủ đề bảo mật rất thực tế: làm sao để pipeline CI/CD như GitHub Actions deploy lên AWS mà không phải cất access key lâu dài trong secret.

#### Là gì và giải quyết vấn đề gì
Cách làm cũ của tôi: tạo một IAM user, sinh <mark>access key</mark>, dán vào secret của GitHub. Khóa này sống rất lâu, ai lấy được là vào được AWS, và tôi thường quên xoay vòng nó. <mark>IAM OIDC identity provider</mark> giải quyết bằng cách để AWS **tin tưởng danh tính do GitHub cấp**. Mỗi lần workflow chạy, GitHub phát một token ngắn hạn (chuẩn OpenID Connect) nói rõ "tôi là workflow của repo này, nhánh này". Workflow đem token đó đổi lấy credential tạm của AWS bằng cách <mark>assume role</mark>. Không có khóa nào lưu lại để mà lộ.

#### Khái niệm cần nhớ
- <mark>OIDC identity provider</mark>: khai báo trong IAM rằng AWS tin một nhà phát hành token bên ngoài (với GitHub là địa chỉ token của GitHub Actions). Làm một lần cho mỗi tài khoản AWS.
- <mark>Audience</mark> (đối tượng nhận token): giá trị mà token nhắm tới, với AWS thường là <mark>sts.amazonaws.com</mark>.
- <mark>IAM role</mark> với <mark>trust policy</mark>: role mà workflow sẽ assume. Trust policy là nơi quy định **ai** được assume.
- <mark>Subject</mark> (<mark>sub</mark>): thông tin trong token cho biết repo và nhánh (hoặc environment) đang chạy. Dùng nó trong điều kiện của trust policy để chỉ đúng repo, đúng nhánh mới vào được.
- <mark>STS</mark>: dịch vụ cấp credential tạm sau khi token hợp lệ.

| | Access key trong secret | OIDC |
|---|---|---|
| Thời hạn credential | Dài, đến khi bạn xoay | Ngắn, mỗi lần chạy một bộ |
| Rủi ro lộ | Lộ là dùng được lâu | Token hết hạn nhanh, lộ cũng ít giá trị |
| Giới hạn theo repo/nhánh | Không | Có, qua điều kiện trên subject |
| Việc phải bảo trì | Xoay khóa định kỳ | Gần như không |

#### Khi nào dùng, khi nào không
**Dùng** mỗi khi CI/CD bên ngoài AWS (GitHub Actions, GitLab CI và các hệ thống hỗ trợ OIDC) cần gọi AWS: đẩy image lên ECR, cập nhật service ECS, ghi S3. Đây là cách được khuyến nghị thay cho access key dài hạn.

**Không áp dụng** cho công cụ không phát token OIDC, hoặc khi chạy trong chính AWS (khi đó dùng role gắn thẳng vào tài nguyên, xem bài sau).

#### Chi phí
Không tính phí cho IAM và OIDC provider. Bạn chỉ trả cho tài nguyên mà pipeline sử dụng.

#### Lưu ý khi làm thật
- **Bẫy lớn nhất**: trust policy quá rộng. Nếu chỉ kiểm tra audience mà không giới hạn subject, bất kỳ repo nào trên GitHub cũng có thể thử assume role của bạn. Luôn ràng buộc subject theo đúng tổ chức, repo và nhánh.
- Tách role theo mục đích: role deploy production chỉ cho nhánh chính, role cho pull request chỉ có quyền đọc.
- Áp dụng nguyên tắc quyền tối thiểu cho role; đừng gắn quyền quản trị cho tiện.
- Workflow cần được cấp quyền lấy token ID trong cấu hình của GitHub, quên cái này sẽ báo lỗi không lấy được token.
- Thời hạn phiên mặc định ngắn, job dài hơn phải để ý.

#### Tóm tắt
- <mark>IAM OIDC</mark> cho phép AWS tin token của GitHub Actions, đổi lấy credential tạm, không cần access key.
- An toàn nằm ở điều kiện trong trust policy: giới hạn đúng repo và nhánh.
- Một lần cấu hình, về sau không phải xoay khóa nữa.

Bài tiếp theo: [IAM Role](/aws-services-part-24/)
