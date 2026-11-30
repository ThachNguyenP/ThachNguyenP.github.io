---
layout: post
title:  "234. AWS service cơ bản (Bài 11: CodeBuild – máy build theo yêu cầu, không cần tự dựng CI server)."
date:   2026-11-30 04:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CodeBuild]
image: assets/images/post_234/aws-codebuild.png
series: aws-services
---
[Bài trước](/aws-services-part-10/) mình nói về <mark>CloudWatch Log Group</mark>, nơi log của hầu hết dịch vụ AWS đổ về. Bài này sang nhóm công cụ CI/CD, bắt đầu với **CodeBuild**: dịch vụ chạy bước build và test cho bạn.

#### Là gì và giải quyết vấn đề gì
Ngày trước, muốn build code tự động tôi phải dựng một con VPS chạy Jenkins, cài đủ runtime, vá lỗi, dọn đĩa đầy, và nó cứ chạy (và tốn tiền) cả khi không có ai commit. <mark>CodeBuild</mark> bỏ hết những việc đó: mỗi lần build, AWS bật một container sạch, chạy các lệnh bạn mô tả, xong thì huỷ. Bạn không quản server nào cả.

Bạn khai báo một **build project**: lấy source từ đâu, chạy trên môi trường nào, chạy những bước gì, xuất kết quả đi đâu. Các bước build thường nằm trong một file cấu hình tên <mark>buildspec</mark> đặt cùng repo, chia thành các pha như cài đặt, build, sau build.

#### Khái niệm cần nhớ
- **Build project**: định nghĩa cách build (source, môi trường, quyền, nơi lưu kết quả).
- **Môi trường build**: chọn image (do AWS dựng sẵn hoặc image riêng của bạn, ví dụ lấy từ <mark>ECR</mark>) và cỡ máy (CPU, RAM). Muốn build Docker image thì phải bật chế độ <mark>privileged</mark>.
- **buildspec**: kịch bản build, khai báo pha chạy, biến môi trường, và **artifacts** (file đầu ra) cần giữ lại, thường đẩy lên <mark>S3</mark>.
- **Service role**: <mark>IAM Role</mark> mà CodeBuild dùng để làm việc (đọc source, ghi log, đẩy image). Cấp tối thiểu quyền cần thiết.
- **Cache**: có thể cache thư mục dependency (qua S3 hoặc cache local) để các lần build sau nhanh hơn.

#### Khi nào dùng, khi nào không

| Tình huống | CodeBuild | CI khác (GitHub Actions, Jenkins...) |
|---|---|---|
| Đã dùng AWS, muốn build nằm trong VPC, truy cập tài nguyên nội bộ | Hợp | Phải cấu hình thêm |
| Cần quyền IAM tự nhiên, không lưu key | Hợp | Cần OIDC hoặc lưu secret |
| Code nằm trên GitHub, muốn trải nghiệm PR mượt, nhiều marketplace action | Được, nhưng kém tiện | Thường tiện hơn |
| Cần build rất nhẹ, hiếm khi chạy | Hợp vì chỉ trả khi chạy | Tuỳ |

Nếu team đã quen một hệ CI khác và không cần tích hợp sâu với AWS thì không có lý do ép chuyển sang CodeBuild.

#### Chi phí
Mô hình là **trả theo thời gian build**, tính theo phút và theo cỡ máy bạn chọn. Không build thì không tốn tiền. Máy càng mạnh thì đơn giá phút càng cao, nên đừng chọn cỡ quá lớn cho việc nhẹ. Ngoài ra còn các khoản đi kèm như log trong <mark>CloudWatch</mark>, lưu artifact trong S3. Mức miễn phí và đơn giá hiện hành bạn xem trên trang giá của AWS.

#### Lưu ý khi làm thật
- **Quên bật privileged** khi build Docker image: lệnh build báo lỗi không kết nối được Docker daemon.
- **Service role thiếu quyền**: lỗi hay gặp nhất, thường là thiếu quyền ghi log hoặc đẩy image lên ECR. Đọc log để biết thiếu action nào.
- **Không cache dependency**: mỗi lần build tải lại cả núi package, vừa chậm vừa tốn phút.
- **Secret để thẳng trong biến môi trường dạng plain text**: nên lấy từ <mark>SSM Parameter Store</mark> hoặc Secrets Manager.
- **Build trong VPC mà không có đường ra internet** (NAT hoặc endpoint) thì không tải được dependency.
- Giữ log nhiều quá sẽ phình tiền lưu trữ, nhớ đặt retention cho Log Group.

#### Tóm tắt
- CodeBuild là máy build theo yêu cầu: bật container, chạy buildspec, xong thì tắt.
- Trả tiền theo phút build, không có server để vá hay dọn.
- Điểm mạnh là tích hợp IAM, VPC và các dịch vụ CI/CD khác của AWS.
- Hay vấp ở quyền của service role, chế độ privileged và cache.

Bài tiếp theo: [CodeCommit](/aws-services-part-12/)
