---
layout: post
title:  "228. AWS service cơ bản (Bài 5: CloudFront – CDN phân phối nội dung)."
date:   2026-11-30 03:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudFront]
image: assets/images/post_228/aws-cloudfront.png
series: aws-services
---
[Bài trước](/aws-services-part-4/) là chuyện chạy job. Quay lại phía người dùng cuối: làm sao để trang web và file tĩnh tải nhanh dù người xem ở bên kia địa cầu. Đó là việc của **CloudFront**.

#### Là gì và giải quyết vấn đề gì
Server của tôi đặt ở Singapore, nhưng người dùng ở Mỹ hay châu Âu thì mỗi lần tải ảnh, JS đều phải đi một vòng xa. **CloudFront** là CDN của AWS: một mạng lưới **edge location** trên toàn cầu giữ **bản sao (cache)** nội dung gần người dùng. Lần đầu có người xin file, edge lấy từ **origin** (S3, ALB, server của bạn) rồi lưu lại; những người sau nhận thẳng từ edge, nhanh hơn và origin đỡ tải.

#### Khái niệm cần nhớ
- **Distribution**: cấu hình CloudFront của bạn, có tên miền dạng <mark>xxxx.cloudfront.net</mark> hoặc tên miền riêng.
- **Origin**: nơi CloudFront lấy nội dung gốc, phổ biến nhất là <mark>S3</mark> và <mark>ALB</mark>.
- **Cache behavior**: quy tắc theo đường dẫn, nói path nào được cache, cache bao lâu (<mark>TTL</mark>), cho phép method nào, có chuyển header/cookie/query string về origin không.
- **Invalidation**: ép xoá cache của một số đường dẫn khi nội dung đổi. Cách khác tốt hơn là đặt tên file có hash phiên bản.
- **OAC** (Origin Access Control): cho phép chỉ CloudFront đọc được bucket S3, bucket giữ ở chế độ riêng tư.

#### Khi nào dùng, khi nào không
| Tình huống | Có nên dùng CloudFront |
|---|---|
| Web tĩnh, ảnh, video, file tải về | Rất nên |
| Người dùng phân tán nhiều quốc gia | Nên |
| API động, ít cache được | Vẫn có ích: HTTPS gần người dùng, chống DDoS cơ bản, nhưng lợi ích cache ít |
| App nội bộ, chỉ ít người cùng khu vực | Thường không cần |

#### Chi phí
Tính chủ yếu theo **lượng dữ liệu truyền ra** và **số request**, theo vùng địa lý. Có gói miễn phí hằng tháng. Điểm hay: dữ liệu từ origin AWS sang CloudFront không bị tính phí truyền như đưa thẳng ra Internet, nên đặt CloudFront trước S3 thường còn rẻ hơn.

#### Lưu ý khi làm thật
- Chứng chỉ ACM cho CloudFront phải ở **us-east-1**.
- Cache sai nội dung cá nhân (như trang có đăng nhập) là sự cố nghiêm trọng; cẩn thận với cookie và header trong cache key.
- Deploy front-end xong thấy bản cũ là do cache; dùng tên file có hash hoặc invalidate.
- Chặn truy cập trực tiếp vào origin (S3 dùng OAC, ALB dùng header bí mật hoặc giới hạn nguồn) để không ai bỏ qua CDN.
- Invalidation có hạn mức miễn phí, vượt thì tính tiền; đừng lạm dụng "xoá hết".

#### Tóm tắt
- CloudFront là CDN, cache nội dung ở edge gần người dùng, giảm độ trễ và tải cho origin.
- Cần nắm distribution, origin, cache behavior, TTL, invalidation, OAC.
- Chú ý cache nhầm nội dung riêng tư và quy tắc chứng chỉ ở us-east-1.

Bài tiếp theo: [CloudTrail – nhật ký ai làm gì trên AWS](/aws-services-part-6/)
