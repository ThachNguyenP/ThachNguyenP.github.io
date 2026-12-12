---
layout: post
title:  "249. AWS cho backend developer (Bài 26: Frontend trên S3 và CloudFront: OAC, cache, tên miền riêng và HTTPS)."
date:   2026-11-30 12:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, S3, CloudFront, ACM, Route 53, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 26
---
Ba bài vừa rồi dùng S3 để chứa file đính kèm của người dùng. Bài này dùng S3 vào một việc khác: chứa **giao diện web** của todo app. Một frontend hiện đại (React, Vue, hay chỉ vài file HTML, CSS, JS như trong bài) sau khi build chỉ còn là các **file tĩnh**: server không cần chạy code gì, chỉ cần trả đúng file khi trình duyệt xin. S3 làm việc đó rất tốt và rất rẻ, nên không cần dựng một máy EC2 với Nginx chỉ để phục vụ vài file.

Nhưng nếu chỉ dùng S3 thì còn thiếu vài thứ. Bucket nằm ở Singapore, nên người dùng ở châu Âu sẽ chờ lâu hơn. Bucket phải mở công khai, điều mà Bài 24 đã cố tránh. Tên miền riêng có HTTPS cũng không gắn thẳng vào S3 được. **CloudFront**, mạng phân phối nội dung (CDN) của AWS, giải quyết cả ba: nó đứng trước bucket, giữ bản sao các file ở hàng trăm điểm trên thế giới gần người dùng, phục vụ qua HTTPS với tên miền của bạn, và là thứ **duy nhất** được đọc bucket.

> **Trong bài này**
> - **Bạn sẽ làm được:** đặt frontend vào một bucket đóng kín; tạo CloudFront distribution trên console với Origin Access Control (OAC) và đọc bucket policy mà console tự viết; gặp và sửa lỗi 403 ở đường dẫn `/` (default root object); xem cache hoạt động qua header `x-cache` và xoá cache bằng invalidation; làm lại toàn bộ bằng Terraform với tên miền `todo.example.com`, chứng chỉ ACM ở `us-east-1`, bản ghi Alias, trang 404 riêng và các header bảo mật.
> - **Thời gian:** khoảng 60 phút, trong đó khoảng 15 phút là chờ CloudFront triển khai.
> - **Chi phí:** gần như **0**. CloudFront có free tier hằng tháng (1 TB dữ liệu ra và 10 triệu request), chứng chỉ ACM công khai miễn phí, bucket chỉ vài KB. Hosted zone 0,50 USD/tháng đã có từ Bài 20.
> - **Cần có:** hosted zone của tên miền từ Bài 20, kiến thức chứng chỉ ACM từ Bài 22, và các bài S3 (23, 24).
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật), D3 (hiệu năng) và D4 (chi phí). Đề rất hay hỏi: OAC và OAI, bucket website endpoint và REST endpoint, chứng chỉ CloudFront phải ở `us-east-1`, TTL và invalidation, price class, custom error response cho SPA, so sánh CloudFront với Global Accelerator.

> **Thuật ngữ trong bài**
> - **CDN** (Content Delivery Network): mạng nhiều máy đặt khắp thế giới, giữ bản sao nội dung gần người dùng để trả nhanh hơn.
> - **Edge location / POP** (Point of Presence): một điểm của CloudFront, nơi trực tiếp nhận request của người dùng. Mỗi POP có một mã sân bay, ví dụ `HKG` là Hồng Kông.
> - **Origin**: nơi chứa bản gốc của nội dung, ở đây là bucket S3. CloudFront chỉ hỏi origin khi chưa có bản sao.
> - **Distribution**: một cấu hình CloudFront, có tên miền riêng dạng `dxxxx.cloudfront.net`.
> - **Cache behavior / cache policy**: luật cho biết đường dẫn nào đi tới origin nào, và được cache bao lâu, theo khoá nào.
> - **TTL** (Time To Live): bản sao trong cache được dùng bao lâu trước khi phải hỏi lại origin.
> - **Cache hit / miss**: hit là CloudFront có sẵn bản sao và trả ngay; miss là phải hỏi origin.
> - **OAC** (Origin Access Control): cơ chế để CloudFront ký request gửi tới S3, nhờ đó bucket chỉ cần cho phép đúng distribution đọc.
> - **Invalidation**: lệnh yêu cầu CloudFront bỏ các bản sao đang cache để lần sau lấy bản mới từ origin.

#### 1. Hai cách phục vụ web từ S3

Trước khi bắt tay, cần biết có hai cách phục vụ một trang web từ S3, vì đề thi rất hay hỏi sự khác nhau, và vì chọn sai cách sẽ buộc bạn phải mở bucket công khai.

##### 1.1. S3 static website hosting

Cách cũ là bật tính năng **Static website hosting** ở tab Properties của bucket. S3 cấp một địa chỉ dạng `http://<bucket>.s3-website-<region>.amazonaws.com`, biết trả `index.html` khi người dùng vào thư mục, có trang lỗi riêng, và có thể chuyển hướng. Nhưng cách này có ba hạn chế lớn: chỉ có **HTTP**, không có HTTPS; bucket phải **công khai** (tắt Block Public Access, thêm policy cho `Principal: *`); và mọi người dùng đều kéo file từ một region.

##### 1.2. CloudFront đứng trước bucket riêng tư

Cách được khuyến nghị hiện nay là giữ bucket **đóng kín** như ở Bài 24 và đặt CloudFront phía trước. Đường đi của một request như sau:

1. Trình duyệt hỏi DNS tên `todo.example.com`. Route 53 trả về địa chỉ của POP CloudFront gần nhất (bản ghi Alias, Bài 20).
2. Trình duyệt mở kết nối HTTPS tới POP đó. POP dùng chứng chỉ ACM cho `todo.example.com`.
3. Nếu POP có sẵn bản sao còn hạn của file, nó trả ngay (cache **hit**), không ai chạm tới S3.
4. Nếu không (cache **miss**), POP gửi request tới bucket ở Singapore, **ký bằng SigV4** nhờ OAC. Bucket policy chỉ cho phép dịch vụ CloudFront đọc khi request thay mặt đúng distribution này. POP nhận file, trả cho người dùng và giữ một bản sao theo TTL.

So sánh hai cách:

| | S3 website endpoint | CloudFront + OAC + REST endpoint |
|---|---|---|
| HTTPS | Không | Có, với chứng chỉ ACM và tên miền riêng |
| Bucket | Phải công khai | Đóng kín, Block Public Access bật |
| Tốc độ ở xa region | Chậm | Nhanh nhờ cache ở edge |
| Trả `index.html` cho thư mục con | Có | Chỉ ở gốc (`default root object`); thư mục con cần CloudFront Function |
| Chặn theo quốc gia, WAF, signed URL | Không | Có |
| Chi phí | Theo request và dữ liệu S3 | Theo request và dữ liệu CloudFront; dữ liệu từ S3 sang CloudFront miễn phí |

Còn một cơ chế cũ hơn OAC là **OAI** (Origin Access Identity). OAI vẫn chạy nhưng là legacy: không hỗ trợ bucket mã hoá bằng SSE-KMS, không hỗ trợ các region mở sau 2022, và không ký request PUT/POST. Đề thi đôi khi vẫn nhắc OAI; với hệ thống mới, luôn chọn OAC.

#### 2. Chuẩn bị frontend và bucket

Frontend của bài này cố tình rất đơn giản: một trang `index.html` có ô nhập việc cần làm, lưu danh sách vào `localStorage` của trình duyệt, cùng file CSS, file JS và một trang `404.html`. Bài 27 sẽ nối trang này với todo API. Thư mục `web/frontend`:

```
web/frontend/
├── 404.html
├── index.html
└── assets/
    ├── app.js
    └── style.css
```

Tạo bucket riêng cho frontend, cùng kiểu tên account regional namespace như Bài 23, rồi tải file lên. Có hai chi tiết đáng chú ý trong lệnh tải: file HTML được gắn `Cache-Control: no-cache` để trình duyệt và CloudFront luôn hỏi lại bản mới, còn các file trong `assets/` được cache 5 phút. Mục 5 sẽ giải thích vì sao chia như vậy.

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
ACC=$(aws sts get-caller-identity --query Account --output text)
W=todo-web-${ACC}-ap-southeast-1-an
F=web/frontend
aws s3api create-bucket --bucket $W --bucket-namespace account-regional \
  --create-bucket-configuration LocationConstraint=ap-southeast-1
aws s3api put-bucket-tagging --bucket $W --tagging "TagSet=[{Key=Project,Value=aws-lab}]"
aws s3 sync $F s3://$W/ --exclude "assets/*" --cache-control "no-cache"
aws s3 sync $F/assets s3://$W/assets/ --cache-control "public, max-age=300"
aws s3api head-object --bucket $W --key index.html --query "{ContentType:ContentType,CacheControl:CacheControl}"
aws s3api head-object --bucket $W --key assets/app.js --query "{ContentType:ContentType,CacheControl:CacheControl}"
aws s3api get-public-access-block --bucket $W --query PublicAccessBlockConfiguration.BlockPublicPolicy
```

```
{
    "Location": "/todo-web-111122223333-ap-southeast-1-an",
    "BucketArn": "arn:aws:s3:::todo-web-111122223333-ap-southeast-1-an"
}
upload: web/frontend/404.html to s3://todo-web-111122223333-ap-southeast-1-an/404.html
upload: web/frontend/index.html to s3://todo-web-111122223333-ap-southeast-1-an/index.html
upload: web/frontend/assets/style.css to s3://todo-web-111122223333-ap-southeast-1-an/assets/style.css
upload: web/frontend/assets/app.js to s3://todo-web-111122223333-ap-southeast-1-an/assets/app.js
{
    "ContentType": "text/html",
    "CacheControl": "no-cache"
}
{
    "ContentType": "text/javascript",
    "CacheControl": "public, max-age=300"
}
true
```

`aws s3 sync` tự đoán `Content-Type` theo đuôi file, và đây là điều quan trọng với web: nếu file HTML bị lưu với kiểu `binary/octet-stream`, trình duyệt sẽ tải nó về thay vì hiển thị. `Cache-Control` được lưu thành metadata của object và S3 trả lại nguyên văn trong header. Bucket vẫn đóng kín: Block Public Access đang bật.

#### 3. Tạo distribution trên console

Mở **CloudFront** trên console (CloudFront là dịch vụ toàn cầu, góc trên phải hiện **Global**), chọn **Create distribution**. Giao diện tạo distribution hiện là một trình hướng dẫn nhiều bước.

##### 3.1. Chọn cách tính tiền

Bước đầu tiên hỏi cách tính tiền. **Flat-rate plans** là các gói giá cố định hằng tháng (có cả gói Free 0 USD) đã gồm CDN, WAF, DNS và một hạn mức sử dụng; **Pay as you go** là cách tính truyền thống theo lượng dữ liệu và số request.

![Choose a plan: Flat-rate plans hoặc Pay as you go; gói Free 0 USD/tháng và Pro 15 USD/tháng]({{ site.baseurl }}/assets/images/post_249/console-01-plan.jpg)

Bài này chọn **Pay as you go**: đây là cách tính mà distribution tạo bằng CLI hay Terraform dùng mặc định, và với vài chục request của lab thì nằm gọn trong free tier. Console giải thích thêm rằng pay-as-you-go không có trần chi phí: nếu một trang thật bị dồn lượng truy cập lớn bất thường, hoá đơn tăng theo. Gói giá cố định hợp với trang có lượng truy cập lớn và cần biết trước chi phí.

##### 3.2. Tên và loại distribution

Bước **Get started** đặt tên cho distribution (lưu thành tag `Name`) và hỏi loại cấu hình. **Single website configuration** là một distribution cho một trang, đúng với ta. Ô **Route 53 managed domain** để trống: ta sẽ gắn tên miền riêng ở phần Terraform.

![Get started: Distribution name todo-web-console, Distribution type Single website configuration]({{ site.baseurl }}/assets/images/post_249/console-02-get-started.jpg)

##### 3.3. Origin và quyền đọc bucket

Bước **Specify origin** là bước quan trọng nhất. Chọn **Origin type** là **Amazon S3**, rồi chọn bucket `todo-web-...` (bấm **Browse S3** hoặc gõ tên miền REST của bucket).

![Specify origin: S3 origin todo-web-...s3.ap-southeast-1.amazonaws.com, ô Allow private S3 bucket access to CloudFront đã tích]({{ site.baseurl }}/assets/images/post_249/console-03-origin.jpg)

Ô **Allow private S3 bucket access to CloudFront** đã được tích sẵn: console sẽ tạo một OAC và tự **viết bucket policy** cho phép distribution này đọc bucket. Phần dưới để mặc định với **Use recommended origin settings** và **Use recommended cache settings tailored to serving S3 content**.

Bước **Enable security** hỏi có bật WAF không. WAF chặn các kiểu tấn công web phổ biến, nhưng có phí riêng (console ước tính khoảng 14 USD/tháng cho 10 triệu request), và một trang tĩnh trong lab không cần. Chọn **Do not enable security protections**; WAF sẽ có bài riêng.

Bước cuối **Review and create** tóm tắt lại các lựa chọn:

![Review and create: tên todo-web-console, Billing Pay-as-you-go, S3 origin todo-web-..., Grant CloudFront access to origin Yes]({{ site.baseurl }}/assets/images/post_249/console-04-review.jpg)

Bảng dưới tóm tắt các lựa chọn và lúc nào nên khác đi:

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Plan** | Cách tính tiền | Pay as you go | Trang có lượng truy cập lớn, cần chi phí cố định |
| **Distribution type** | Một trang hay nhiều trang dùng chung cấu hình | Single website | Nền tảng SaaS phục vụ nhiều tên miền khách hàng |
| **Origin type** | Loại nơi chứa bản gốc | Amazon S3 | ELB, API Gateway cho phần động (Bài 27) |
| **S3 origin** | Bucket nguồn, qua REST endpoint | `todo-web-...s3.ap-southeast-1.amazonaws.com` | **Không** dùng website endpoint `s3-website-...` nếu muốn bucket riêng tư |
| **Allow private S3 bucket access** | Tạo OAC và bucket policy | Bật | Gần như không bao giờ tắt |
| **Cache settings** | Cache policy cho behavior mặc định | Recommended cho S3 | Tự chọn khi cần cache theo query string, header, cookie |
| **WAF** | Tường lửa ứng dụng web | Không bật | Trang thật nhận dữ liệu từ người dùng, cần chặn bot hay tấn công |

Bấm **Create distribution**. Console tạo xong ngay, nhưng trạng thái **Last modified** là **Deploying**: cấu hình đang được đẩy ra mọi POP trên thế giới.

![Successfully created new distribution: todo-web-console, Distribution domain name d1efco881p1vvk.cloudfront.net, Last modified Deploying]({{ site.baseurl }}/assets/images/post_249/console-05-created.jpg)

#### 4. Đọc lại bằng CLI: console đã làm gì

Console đã làm nhiều việc thay ta trong một cú bấm. Đọc lại bằng CLI để biết chính xác là những việc gì. Trước hết gắn tag `Project` (bước Get started không cho thêm tag ngoài `Name`), rồi xem cấu hình distribution, OAC và bucket policy:

```bash
D=E2MD3T9YWLS7CG                  # ID của distribution, lấy từ console
CF=d1efco881p1vvk.cloudfront.net
aws cloudfront tag-resource --resource arn:aws:cloudfront::${ACC}:distribution/$D \
  --tags "Items=[{Key=Project,Value=aws-lab}]"
aws cloudfront get-distribution-config --id $D --query "DistributionConfig.{Root:DefaultRootObject,PriceClass:PriceClass,Http:HttpVersion,IPv6:IsIPV6Enabled,Origin:Origins.Items[0].{Domain:DomainName,OAC:OriginAccessControlId,OAI:S3OriginConfig.OriginAccessIdentity},Behavior:DefaultCacheBehavior.{Viewer:ViewerProtocolPolicy,Methods:AllowedMethods.Items,CachePolicy:CachePolicyId,Compress:Compress}}"
aws cloudfront list-origin-access-controls \
  --query "OriginAccessControlList.Items[].{Id:Id,Type:OriginAccessControlOriginType,Signing:SigningBehavior,Protocol:SigningProtocol}"
aws s3api get-bucket-policy --bucket $W --query Policy --output text | python3 -m json.tool
```

<details markdown="1">
<summary>Kết quả (khoảng 60 dòng)</summary>

```
{
    "Root": "",
    "PriceClass": "PriceClass_All",
    "Http": "http2",
    "IPv6": true,
    "Origin": {
        "Domain": "todo-web-111122223333-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com",
        "OAC": "E39262RNT2D82W",
        "OAI": ""
    },
    "Behavior": {
        "Viewer": "redirect-to-https",
        "Methods": [
            "HEAD",
            "GET"
        ],
        "CachePolicy": "658327ea-f89d-4fab-a63d-7e88639e58f6",
        "Compress": true
    }
}
[
    {
        "Id": "E39262RNT2D82W",
        "Type": "s3",
        "Signing": "always",
        "Protocol": "sigv4"
    }
]
{
    "Version": "2008-10-17",
    "Id": "PolicyForCloudFrontPrivateContent",
    "Statement": [
        {
            "Sid": "AllowCloudFrontServicePrincipal",
            "Effect": "Allow",
            "Principal": {
                "Service": "cloudfront.amazonaws.com"
            },
            "Action": "s3:GetObject",
            "Resource": "arn:aws:s3:::todo-web-111122223333-ap-southeast-1-an/*",
            "Condition": {
                "ArnLike": {
                    "AWS:SourceArn": "arn:aws:cloudfront::111122223333:distribution/E2MD3T9YWLS7CG"
                }
            }
        }
    ]
}
```

</details>

Các điểm đáng chú ý:

| Thấy gì | Nghĩa là gì |
|---|---|
| `Root: ""` | Chưa có **default root object**. Mục 5.2 sẽ cho thấy hậu quả |
| `PriceClass_All` | Dùng mọi POP trên thế giới, kể cả những nơi giá đắt hơn (mục 7.3) |
| `OAC` có giá trị, `OAI` rỗng | Origin dùng OAC, không dùng cơ chế cũ |
| `Viewer: redirect-to-https` | Request HTTP được chuyển hướng 301 sang HTTPS |
| `Methods: HEAD, GET` | Chỉ cho đọc, đủ cho một trang tĩnh |
| `CachePolicy: 658327ea-...` | Policy có sẵn **Managed-CachingOptimized**: TTL mặc định 1 ngày, không đưa query string, header và cookie vào khoá cache, hỗ trợ nén gzip và Brotli |
| `Signing: always`, `sigv4` | CloudFront luôn ký request gửi tới S3 |
| Bucket policy, `Principal: cloudfront.amazonaws.com` | Cho phép **dịch vụ** CloudFront đọc, không phải một người dùng IAM nào |
| `Condition: AWS:SourceArn` | Chỉ khi request thay mặt **đúng distribution này**. Distribution của người khác, cũng là dịch vụ CloudFront, không đọc được bucket của bạn |

Bucket policy này giống hệt cách queue policy của Bài 25 cho phép dịch vụ S3 gửi event: principal là một dịch vụ AWS, và điều kiện `SourceArn` giới hạn đúng tài nguyên được phép.

#### 5. Thử distribution

Lệnh `wait` chờ tới khi distribution triển khai xong ở mọi POP. Lần này mất khoảng 3 phút:

```bash
aws cloudfront wait distribution-deployed --id $D
aws cloudfront get-distribution --id $D --query Distribution.Status
```

```
"Deployed"
```

##### 5.1. Đi qua CloudFront và đi thẳng S3

Thử bốn request: gọi thẳng URL của S3, gọi qua CloudFront hai lần, và gọi bằng HTTP:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://$W.s3.ap-southeast-1.amazonaws.com/index.html
curl -sI https://$CF/index.html | grep -iE "^(HTTP|content-type|cache-control|x-cache|x-amz-cf-pop|via)"
curl -sI https://$CF/index.html | grep -iE "^(HTTP|x-cache)"
curl -sI http://$CF/index.html | grep -iE "^(HTTP|location)"
```

```
403
HTTP/2 200
content-type: text/html
cache-control: no-cache
x-cache: Miss from cloudfront
via: 1.1 7e7f38a56d36a6df20a905fa46aae3b6.cloudfront.net (CloudFront)
x-amz-cf-pop: HKG61-P1
HTTP/2 200
x-cache: Miss from cloudfront
HTTP/1.1 301 Moved Permanently
Location: https://d1efco881p1vvk.cloudfront.net/index.html
```

Gọi thẳng S3 nhận **403**: bucket vẫn đóng kín với mọi người, trừ CloudFront. Qua CloudFront thì nhận **200**, với `Content-Type` và `Cache-Control` đúng như metadata đã đặt. Header `x-amz-cf-pop: HKG61-P1` cho biết request được POP ở Hồng Kông phục vụ, POP gần máy tôi nhất lúc đó (ở Việt Nam). Request HTTP được chuyển hướng **301** sang HTTPS.

Cả hai lần gọi `index.html` đều là `Miss`. Đây là tác dụng của `Cache-Control: no-cache`: CloudFront không dùng lại bản sao của HTML mà luôn hỏi S3, nên người dùng luôn thấy trang mới nhất ngay sau khi triển khai.

##### 5.2. Chuyện thật: trang chủ trả 403

Người dùng sẽ gõ địa chỉ trang chủ chứ không gõ `/index.html`. Thử đường dẫn `/` và một trang không tồn tại:

```bash
curl -s -i https://$CF/ | grep -vE "^(date|x-amz-cf-id|via)"
curl -s -o /dev/null -w "%{http_code}\n" https://$CF/khong-co.html
```

```
HTTP/2 403
content-type: application/xml
x-amz-bucket-region: ap-southeast-1
server: AmazonS3
x-cache: Error from cloudfront
x-amz-cf-pop: HKG61-P1

<?xml version="1.0" encoding="UTF-8"?>
<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>
403
```

Trang chủ trả lỗi **AccessDenied** dạng XML của S3. CloudFront chuyển đường dẫn `/` thành key rỗng, và bucket không có object nào như vậy. Còn vì sao là 403 mà không phải 404? Vì bucket policy chỉ cho CloudFront quyền `s3:GetObject`, không có `s3:ListBucket`. Khi không có quyền liệt kê, S3 không tiết lộ object có tồn tại hay không, và trả 403 cho mọi key không có (Bài 24 đã gặp hành vi này). Trang không tồn tại vì thế cũng nhận 403.

Cách sửa trang chủ là đặt **default root object** là `index.html`. Trên console, đây là ô **Default root object** ở tab General, mục Settings, nút **Edit**. Bằng CLI thì hơi vòng: `update-distribution` nhận **toàn bộ** cấu hình chứ không nhận riêng một trường, và đòi gửi kèm `ETag` của cấu hình hiện tại:

```bash
aws cloudfront get-distribution-config --id $D > dist.json
python3 -c "import json; d=json.load(open('dist.json')); c=d['DistributionConfig']; c['DefaultRootObject']='index.html'; json.dump(c, open('dist-new.json','w'))"
aws cloudfront update-distribution --id $D --distribution-config file://dist-new.json
ETAG=$(python3 -c "import json; print(json.load(open('dist.json'))['ETag'])")
aws cloudfront update-distribution --id $D --distribution-config file://dist-new.json --if-match $ETAG \
  --query "{ETag:ETag,Status:Distribution.Status,Root:Distribution.DistributionConfig.DefaultRootObject}"
aws cloudfront wait distribution-deployed --id $D
curl -s -o /dev/null -w "/ -> %{http_code} %{content_type}\n" https://$CF/
```

```
aws: [ERROR]: An error occurred (InvalidIfMatchVersion) when calling the UpdateDistribution operation: The If-Match version is missing or not valid for the resource.
{
    "ETag": "ETVPDKIKX0DER",
    "Status": "InProgress",
    "Root": "index.html"
}
/ -> 200 text/html
```

Lần gọi đầu bị từ chối vì thiếu `--if-match`. `ETag` là "số phiên bản" của cấu hình: CloudFront chỉ nhận thay đổi khi bạn chứng minh mình đang sửa đúng phiên bản mới nhất, để hai người cùng sửa không vô tình ghi đè thay đổi của nhau. Lần gọi sau có `ETag`, cấu hình được nhận và trả về `ETag` mới. Thay đổi lần này triển khai trong khoảng một phút, và trang chủ trả **200**.

Lưu ý default root object chỉ áp dụng cho **gốc** `/`. Đường dẫn `/docs/` không tự thành `/docs/index.html`; muốn vậy phải dùng một **CloudFront Function** nhỏ để viết lại URL. Trang không tồn tại vẫn trả 403 dạng XML; phần Terraform sẽ đổi nó thành trang 404 đẹp hơn.

#### 6. Cache và invalidation

Phần lớn lợi ích của CloudFront đến từ cache. Nhưng cache cũng đặt ra một câu hỏi cho mỗi lần triển khai: nếu POP đang giữ bản cũ của `style.css`, người dùng sẽ thấy bản cũ tới khi nào?

##### 6.1. Thấy cache hoạt động

Gọi `assets/app.js`, file được đặt `max-age=300`, ba lần liên tiếp:

```bash
for i in 1 2 3; do curl -sI https://$CF/assets/app.js | grep -iE "^(x-cache|cache-control)" | tr -d "\r" | paste -sd " " -; done
```

```
cache-control: public, max-age=300 x-cache: Miss from cloudfront
cache-control: public, max-age=300 x-cache: Miss from cloudfront
cache-control: public, max-age=300 x-cache: Hit from cloudfront
```

Lần đầu là `Miss`: POP chưa có file nên lấy từ S3. Lần thứ ba là `Hit`: POP trả bản sao mà không hỏi S3. Lần thứ hai cũng là `Miss` dù POP vừa lấy file: mỗi POP gồm nhiều máy, và request có thể rơi vào máy khác chưa có bản sao. CloudFront có thêm một lớp cache khu vực (regional edge cache) phía sau các POP, nên những lần miss như vậy thường không đi tới tận S3.

TTL thực tế do cache policy và header của origin cùng quyết định. Với **CachingOptimized** (TTL tối thiểu 1 giây, mặc định 1 ngày, tối đa 1 năm), nếu origin gửi `Cache-Control: max-age=300` thì CloudFront giữ bản sao 300 giây; nếu origin không gửi header nào, CloudFront giữ 1 ngày.

##### 6.2. Sửa file, và cache vẫn giữ bản cũ

Giờ giả lập một lần triển khai: thêm một dòng vào đầu `style.css` và tải lên S3, rồi gọi lại qua CloudFront:

```bash
{ echo "/* v2: doi mau nut */"; cat $F/assets/style.css; } > style-v2.css
aws s3 cp style-v2.css s3://$W/assets/style.css --cache-control "public, max-age=300" --content-type text/css --quiet
aws s3 cp s3://$W/assets/style.css - | head -1
curl -s -D - https://$CF/assets/style.css -o body.txt | grep -iE "^(x-cache|age)"; head -1 body.txt
```

```
/* v2: doi mau nut */
x-cache: Hit from cloudfront
age: 2
body { font-family: -apple-system, "Segoe UI", sans-serif; background: #f5f6f8; color: #1d2433; }
```

S3 đã có bản v2, nhưng CloudFront vẫn trả **bản cũ** (`Hit`, dòng đầu vẫn là `body {...`). Header `age: 2` cho biết bản sao này đã nằm trong cache 2 giây. Nếu không làm gì, người dùng sẽ thấy CSS cũ tới khi bản sao hết hạn 300 giây.

##### 6.3. Invalidation

**Invalidation** yêu cầu CloudFront bỏ các bản sao khớp đường dẫn ở mọi POP. Đường dẫn có thể dùng `*` ở cuối:

```bash
aws cloudfront create-invalidation --distribution-id $D --paths "/assets/*" \
  --query "Invalidation.{Id:Id,Status:Status,Paths:InvalidationBatch.Paths.Items}"
aws cloudfront wait invalidation-completed --distribution-id $D --id IE651L0PBYVR97D4OYKW80F7AR
curl -s -D - https://$CF/assets/style.css -o body.txt | grep -iE "^(x-cache|age)"; head -1 body.txt
```

```
{
    "Id": "IE651L0PBYVR97D4OYKW80F7AR",
    "Status": "InProgress",
    "Paths": [
        "/assets/*"
    ]
}
x-cache: Miss from cloudfront
/* v2: doi mau nut */
```

Invalidation hoàn tất trong khoảng 20 giây. Lần gọi tiếp theo là `Miss` và trả bản v2.

Invalidation có giới hạn: 1.000 đường dẫn đầu tiên mỗi tháng miễn phí, sau đó tính phí theo đường dẫn (một mẫu `/*` tính là một đường dẫn), và người dùng có thể vẫn giữ bản cũ trong cache **của trình duyệt** cho tới hết `max-age`. Vì vậy, cách triển khai frontend phổ biến là:

- File HTML đặt `no-cache` (hoặc TTL rất ngắn), để mỗi lần mở trang đều lấy HTML mới.
- File CSS, JS, ảnh có **mã băm nội dung trong tên**, ví dụ `app.3f9a1c.js`. Các công cụ build như Vite hay webpack tự làm việc này. File mới có tên mới, HTML mới trỏ tới tên mới, nên có thể đặt cache rất dài (`max-age=31536000, immutable`) mà không bao giờ cần invalidation.
- Chỉ dùng invalidation cho trường hợp đặc biệt, như sửa gấp một file không đổi được tên.

#### 7. Làm bằng Terraform, với tên miền riêng và HTTPS

Distribution trên console dùng tên `dxxxx.cloudfront.net`. Người dùng thật cần một tên dễ nhớ như `todo.example.com`, có HTTPS. Phần này làm lại toàn bộ bằng Terraform, thêm tên miền, chứng chỉ và trang 404, trong một stack mới `infra/web`.

##### 7.1. Chứng chỉ phải ở us-east-1

Bài 22 đã nói chứng chỉ ACM là tài nguyên theo region và phải nằm cùng region với ALB. CloudFront là ngoại lệ: nó là dịch vụ toàn cầu, và **chỉ đọc chứng chỉ ở `us-east-1`** (N. Virginia), bất kể bucket hay người dùng ở đâu. Vì vậy, stack cần hai provider: một cho Singapore (bucket) và một cho `us-east-1` (chứng chỉ), giống cách Bài 25 thêm provider cho Tokyo. File `providers.tf`:

```hcl
provider "aws" {
  region  = var.region
  profile = var.aws_profile

  # Mọi tài nguyên Terraform tạo ra đều tự mang các tag này.
  default_tags {
    tags = {
      Project   = "aws-lab"
      ManagedBy = "terraform"
    }
  }
}

# CloudFront chỉ đọc chứng chỉ ACM ở us-east-1 (N. Virginia).
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = "aws-lab"
      ManagedBy = "terraform"
    }
  }
}
```

`variables.tf` thêm biến `domain` (đặt trong `terraform.tfvars`, như Bài 20), `subdomain` mặc định `todo`, và `site_dir` trỏ tới thư mục frontend.

##### 7.2. Bucket và các file

File `main.tf` tạo bucket, tải từng file lên bằng `for_each`, và viết bucket policy cho OAC:

```hcl
data "aws_caller_identity" "me" {}

locals {
  site_name = "${var.subdomain}.${var.domain}"

  # S3 không tự đoán Content-Type khi Terraform tải file lên: phải tự đặt.
  mime = {
    html = "text/html; charset=utf-8"
    css  = "text/css; charset=utf-8"
    js   = "text/javascript; charset=utf-8"
    svg  = "image/svg+xml"
    png  = "image/png"
    ico  = "image/x-icon"
  }

  files = fileset(var.site_dir, "**")
}

# ---------- Bucket chứa frontend: đóng kín, chỉ CloudFront đọc được ----------
resource "aws_s3_bucket" "web" {
  bucket           = "todo-tf-web-${data.aws_caller_identity.me.account_id}-${var.region}-an"
  bucket_namespace = "account-regional"
  force_destroy    = true
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_object" "site" {
  for_each = local.files

  bucket       = aws_s3_bucket.web.id
  key          = each.value
  source       = "${var.site_dir}/${each.value}"
  etag         = filemd5("${var.site_dir}/${each.value}")
  content_type = lookup(local.mime, reverse(split(".", each.value))[0], "application/octet-stream")

  # HTML luôn hỏi lại để người dùng thấy bản mới ngay; css/js được cache 5 phút.
  cache_control = endswith(each.value, ".html") ? "no-cache" : "public, max-age=300"
}

# Bucket policy: chỉ dịch vụ CloudFront, và chỉ khi thay mặt đúng distribution này.
data "aws_iam_policy_document" "web" {
  statement {
    sid       = "AllowCloudFrontOAC"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.web.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.web.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "web" {
  bucket = aws_s3_bucket.web.id
  policy = data.aws_iam_policy_document.web.json

  depends_on = [aws_s3_bucket_public_access_block.web]
}
```

Hai chi tiết cần giải thích. Thứ nhất, khác với `aws s3 sync`, Terraform **không đoán** `Content-Type`; nếu bỏ trống, mọi file sẽ là `binary/octet-stream` và trình duyệt sẽ tải trang về thay vì hiển thị. Map `mime` tra theo đuôi file. Thứ hai, `etag = filemd5(...)` giúp Terraform biết file đã thay đổi để tải lại; mục 9 sẽ dùng điều này để triển khai bản mới.

Trong thực tế, Terraform thường chỉ tạo **hạ tầng** (bucket, distribution), còn file frontend được CI đẩy lên bằng `aws s3 sync` sau mỗi lần build. Bài này để Terraform tải file cho gọn một stack.

##### 7.3. Chứng chỉ, distribution và DNS

File `acm.tf` xin chứng chỉ ở `us-east-1` và xác minh bằng DNS, giống hệt Bài 22, chỉ khác `provider`:

```hcl
# ---------- Chứng chỉ HTTPS cho todo.<domain>, ở us-east-1 ----------
data "aws_route53_zone" "main" {
  name = var.domain
}

resource "aws_acm_certificate" "web" {
  provider          = aws.us_east_1
  domain_name       = local.site_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Bản ghi CNAME để ACM xác minh ta sở hữu tên miền (như Bài 22).
resource "aws_route53_record" "cert_validation" {
  for_each = {
    for o in aws_acm_certificate.web.domain_validation_options : o.domain_name => o
  }

  zone_id = data.aws_route53_zone.main.zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 60
}

# Chờ tới khi chứng chỉ ISSUED rồi mới cho CloudFront dùng.
resource "aws_acm_certificate_validation" "web" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.web.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}
```

File `cloudfront.tf` gồm OAC, distribution và hai bản ghi Alias:

```hcl
# ---------- CloudFront: phục vụ bucket qua HTTPS, với tên miền riêng ----------
resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "todo-tf-web-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Các policy có sẵn của AWS (managed): không phải tự viết.
data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_response_headers_policy" "security" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_distribution" "web" {
  enabled             = true
  comment             = "todo frontend (Bai 26)"
  aliases             = [local.site_name]
  default_root_object = "index.html"
  price_class         = "PriceClass_200"
  http_version        = "http2and3"
  is_ipv6_enabled     = true

  origin {
    origin_id                = "s3-web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  default_cache_behavior {
    target_origin_id           = "s3-web"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
  }

  # Key không tồn tại: S3 trả 403 (CloudFront không có quyền ListBucket).
  # Đổi thành trang 404.html với mã 404 cho người dùng.
  custom_error_response {
    error_code            = 403
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.web.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# ---------- DNS: todo.<domain> trỏ vào CloudFront bằng Alias ----------
resource "aws_route53_record" "web" {
  for_each = toset(["A", "AAAA"])

  zone_id = data.aws_route53_zone.main.zone_id
  name    = local.site_name
  type    = each.value

  alias {
    name                   = aws_cloudfront_distribution.web.domain_name
    zone_id                = aws_cloudfront_distribution.web.hosted_zone_id
    evaluate_target_health = false
  }
}
```

Các tham số của distribution:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `aliases` | Tên miền riêng mà distribution nhận | `todo.example.com` | Thêm `www.` hay tên khác; chứng chỉ phải phủ mọi tên |
| `default_root_object` | File trả cho đường dẫn `/` | `index.html` | Hầu như luôn đặt cho trang web |
| `price_class` | Nhóm POP được dùng | `PriceClass_200`: mọi nơi trừ vài vùng đắt nhất (như Nam Mỹ) | `PriceClass_100` (Bắc Mỹ, châu Âu, Israel) rẻ nhất; `PriceClass_All` khi có người dùng khắp nơi |
| `http_version` | Giao thức với trình duyệt | HTTP/2 và HTTP/3 | Hầu như không cần đổi |
| `origin_access_control_id` | Ký request tới S3 bằng OAC | OAC vừa tạo | |
| `viewer_protocol_policy` | Xử lý request HTTP | `redirect-to-https` | `https-only` trả 403 cho HTTP; `allow-all` không nên dùng |
| `cache_policy_id` | TTL và khoá cache | Managed-CachingOptimized | API động: Managed-CachingDisabled (Bài 27) |
| `response_headers_policy_id` | Header CloudFront thêm vào phản hồi | Managed-SecurityHeadersPolicy (HSTS, nosniff, X-Frame-Options...) | Cần CORS hay Content-Security-Policy riêng thì tự viết policy |
| `custom_error_response` | Đổi lỗi từ origin thành trang khác | 403 thành `/404.html` với mã 404 | SPA: 403 và 404 thành `/index.html` với mã 200 |
| `viewer_certificate` | Chứng chỉ HTTPS | ACM ở `us-east-1`, `sni-only`, TLS tối thiểu 1.2 | `vip` (IP riêng) chỉ cho client rất cũ không hỗ trợ SNI, phí 600 USD/tháng |

Về DNS: bản ghi **Alias** (Bài 20) trỏ thẳng tên `todo.example.com` vào distribution, cả bản ghi `A` (IPv4) và `AAAA` (IPv6, vì `is_ipv6_enabled`). `hosted_zone_id` của mọi distribution CloudFront là cùng một giá trị cố định, provider tự điền. Truy vấn DNS tới bản ghi Alias trỏ vào CloudFront không tính phí.

Lưu ý thứ tự phụ thuộc: distribution dùng `aws_acm_certificate_validation.web.certificate_arn` chứ không dùng thẳng `aws_acm_certificate.web.arn`. Nhờ vậy Terraform chờ chứng chỉ được cấp xong rồi mới tạo distribution; gắn chứng chỉ đang `PENDING_VALIDATION` vào CloudFront sẽ bị từ chối.

##### 7.4. Plan và apply

```bash
cd infra/web
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

```
Plan: 14 to add, 0 to change, 0 to destroy.

aws_cloudfront_origin_access_control.web: Creation complete after 1s [id=E33YH0LOKG4Q1T]
aws_s3_bucket.web: Creation complete after 2s [id=todo-tf-web-111122223333-ap-southeast-1-an]
aws_s3_bucket_public_access_block.web: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an]
aws_s3_object.site["404.html"]: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an/404.html]
aws_s3_object.site["assets/app.js"]: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an/assets/app.js]
aws_s3_object.site["assets/style.css"]: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an/assets/style.css]
aws_s3_object.site["index.html"]: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an/index.html]
aws_acm_certificate.web: Creation complete after 7s [id=arn:aws:acm:us-east-1:111122223333:certificate/84c86b73-847e-498e-bc3d-f6645e3b970e]
aws_route53_record.cert_validation["todo.example.com"]: Creation complete after 32s [id=Z02464652Y9U835DDUAP6__71be47884b441dbd55e40a3224f95f37.todo.example.com._CNAME]
aws_acm_certificate_validation.web: Creation complete after 2s [id=2026-12-12 10:58:06.563 +0000 UTC]
aws_cloudfront_distribution.web: Creation complete after 3m14s [id=E1O01W5T5JT026]
aws_s3_bucket_policy.web: Creation complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an]
aws_route53_record.web["A"]: Creation complete after 32s [id=Z02464652Y9U835DDUAP6_todo.example.com_A]
aws_route53_record.web["AAAA"]: Creation complete after 32s [id=Z02464652Y9U835DDUAP6_todo.example.com_AAAA]
Apply complete! Resources: 14 added, 0 changed, 0 destroyed.

bucket = "todo-tf-web-111122223333-ap-southeast-1-an"
cloudfront_domain = "d2qqerwceusr2e.cloudfront.net"
distribution_id = "E1O01W5T5JT026"
site_url = "https://todo.example.com"
```

Thứ tự trong log phản ánh chuỗi phụ thuộc. Chứng chỉ được tạo, bản ghi xác minh được ghi vào Route 53 (32 giây là thời gian Route 53 đồng bộ thay đổi), rồi ACM xác minh chỉ trong 2 giây. Distribution mất hơn 3 phút vì Terraform chờ tới khi nó triển khai xong ở mọi POP. Bucket policy đứng sau distribution vì cần ARN của nó. Cả quá trình mất khoảng 4,5 phút.

#### 8. Thử tên miền riêng

Đầu tiên hỏi DNS, rồi gọi trang chủ bằng HTTPS và HTTP, một trang không tồn tại, và gọi thẳng bucket:

```bash
S=todo.example.com
dig +short A $S | head -3
dig +short AAAA $S | head -2
curl -sI https://$S/ | grep -iE "^(HTTP|content-type|cache-control|x-cache|strict-transport|x-content-type|x-frame|referrer|x-xss)"
curl -sI http://$S/ | grep -iE "^(HTTP|location)"
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" https://$S/khong-co.html
curl -s https://$S/khong-co.html | grep -o "<h1>.*</h1>"
curl -s -o /dev/null -w "%{http_code}\n" https://todo-tf-web-${ACC}-ap-southeast-1-an.s3.ap-southeast-1.amazonaws.com/index.html
```

```
3.175.214.116
3.175.214.29
3.175.214.23
2600:9000:2939:3e00:14:8e83:8180:93a1
2600:9000:2939:4800:14:8e83:8180:93a1
HTTP/2 200
content-type: text/html; charset=utf-8
cache-control: no-cache
x-cache: Miss from cloudfront
x-xss-protection: 1; mode=block
x-frame-options: SAMEORIGIN
referrer-policy: strict-origin-when-cross-origin
x-content-type-options: nosniff
strict-transport-security: max-age=31536000
HTTP/1.1 301 Moved Permanently
Location: https://todo.example.com/
404 text/html; charset=utf-8
<h1>404</h1>
403
```

Từng dòng khớp với cấu hình:

- DNS trả về **nhiều IP**, cả IPv4 lẫn IPv6, đều là IP của POP CloudFront gần nhất. Khác với bản ghi Alias trỏ vào ALB ở Bài 20, các IP này thay đổi theo vị trí người hỏi.
- Trang chủ trả **200** ngay, nhờ default root object. `Content-Type` có `charset=utf-8` như map `mime` đã đặt.
- Năm header cuối do **response headers policy** thêm vào. `strict-transport-security` (HSTS) bảo trình duyệt chỉ dùng HTTPS cho tên miền này trong một năm; `x-content-type-options: nosniff` cấm trình duyệt tự đoán kiểu file; `x-frame-options: SAMEORIGIN` chặn trang khác nhúng trang này vào iframe (chống clickjacking).
- HTTP được chuyển hướng 301 sang HTTPS.
- Trang không tồn tại giờ trả **404** với nội dung `404.html`, thay vì 403 dạng XML: đó là `custom_error_response`.
- Gọi thẳng bucket vẫn **403**.

Xem chứng chỉ mà CloudFront trình ra:

```bash
echo | openssl s_client -connect $S:443 -servername $S 2>/dev/null | openssl x509 -noout -subject -issuer -dates
```

```
subject= /CN=todo.example.com
issuer= /C=US/O=Amazon/CN=Amazon RSA 2048 S22
notBefore=Dec 12 09:57:55 2026 GMT
notAfter=Jun 28 10:57:55 2027 GMT
```

Chứng chỉ do Amazon cấp cho đúng `todo.example.com`, có hạn khoảng 6,5 tháng. Thời hạn chứng chỉ công khai đang được cả ngành rút ngắn dần, nhưng với ACM bạn không cần bận tâm: chứng chỉ đang được dùng và còn bản ghi xác minh DNS sẽ được ACM **tự gia hạn**.

Cuối cùng mở trang trong trình duyệt và thêm vài việc:

![Trang todo app tại todo.example.com: tiêu đề Todo app, dòng Frontend tĩnh trên S3 + CloudFront phiên bản v1, hai việc Gia hạn bảo hiểm xe và Đóng tiền điện tháng 12]({{ site.baseurl }}/assets/images/post_249/web-01-site.jpg)

Trang, CSS và JS đều được tải qua CloudFront, và danh sách việc được lưu trong trình duyệt.

#### 9. Triển khai bản mới

Một lần triển khai frontend thường gặp: sửa HTML. Đổi `v1` thành `v2` trong `index.html`, rồi chạy lại Terraform:

```bash
sed -i '' 's/<span id="version">v1</<span id="version">v2</' web/frontend/index.html   # Linux: sed -i
curl -s https://$S/ | grep -o 'version">v.'
terraform apply
curl -s -D - https://$S/ -o idx.html | grep -iE "^x-cache"; grep -o 'version">v.' idx.html
```

```
version">v1
  # aws_s3_object.site["index.html"] will be updated in-place
      ~ etag                                  = "0ded1df28b6f8f98cf84d16724e02775" -> "06624be95b3b32412c009126e93bf7a1"
aws_s3_object.site["index.html"]: Modifications complete after 0s [id=todo-tf-web-111122223333-ap-southeast-1-an/index.html]
Apply complete! Resources: 0 added, 1 changed, 0 destroyed.
x-cache: Miss from cloudfront
version">v2
```

Terraform thấy `etag` (MD5 của file) đổi nên chỉ tải lại `index.html`. Ngay lần gọi tiếp theo, CloudFront đã trả **v2**, không cần invalidation, vì HTML được đặt `no-cache`. Nếu đổi `style.css`, người dùng có thể thấy bản cũ tới 5 phút, và đó là lúc cần đổi tên file theo mã băm hoặc dùng invalidation như mục 6.3.

#### 10. Kiểm tra

Như các bài trước, kiểm tra theo ba mức. Phần thử thật đã làm ở mục 8 và 9.

##### 10.1. Đọc lại cấu hình

Terraform không thấy khác biệt nào giữa code và thực tế:

```bash
terraform -chdir=infra/web plan -detailed-exitcode >/dev/null; echo "plan exit=$?"
```

```
plan exit=0
```

##### 10.2. Hỏi AWS

Hỏi lại các điểm quan trọng nhất: distribution có đúng tên miền, root object, chuyển hướng, chứng chỉ và trang lỗi không; chứng chỉ có được cấp và đang được dùng không; bucket có công khai không:

```bash
D=$(terraform -chdir=infra/web output -raw distribution_id)
B=$(terraform -chdir=infra/web output -raw bucket)
aws cloudfront get-distribution-config --id $D --query "DistributionConfig.{Aliases:Aliases.Items,Root:DefaultRootObject,Viewer:DefaultCacheBehavior.ViewerProtocolPolicy,Cert:ViewerCertificate.{Ssl:SSLSupportMethod,MinTLS:MinimumProtocolVersion},Errors:CustomErrorResponses.Items[].[ErrorCode,ResponseCode,ResponsePagePath]}"
aws acm describe-certificate --region us-east-1 --certificate-arn <ARN của chứng chỉ> \
  --query "Certificate.{Status:Status,InUseBy:length(InUseBy),Renewal:RenewalEligibility}"
aws s3api get-bucket-policy-status --bucket $B
```

```
{
    "Aliases": [
        "todo.example.com"
    ],
    "Root": "index.html",
    "Viewer": "redirect-to-https",
    "Cert": {
        "Ssl": "sni-only",
        "MinTLS": "TLSv1.2_2021"
    },
    "Errors": [
        [
            403,
            "404",
            "/404.html"
        ]
    ]
}
{
    "Status": "ISSUED",
    "InUseBy": 1,
    "Renewal": "ELIGIBLE"
}
{
    "PolicyStatus": {
        "IsPublic": false
    }
}
```

Chứng chỉ `ISSUED`, đang được một tài nguyên (distribution) dùng, và đủ điều kiện tự gia hạn. Bucket policy **không** bị coi là công khai, dù nó cho phép một dịch vụ AWS đọc: điều kiện `AWS:SourceArn` giới hạn đúng một distribution.

#### Dọn tài nguyên

Distribution tạo trên console phải dọn bằng tay, và CloudFront không cho xoá một distribution đang bật:

```bash
aws cloudfront delete-distribution --id $D --if-match $(aws cloudfront get-distribution-config --id $D --query ETag --output text)
```

```
aws: [ERROR]: An error occurred (DistributionNotDisabled) when calling the DeleteDistribution operation: The distribution you are trying to delete has not been disabled.
```

Phải **tắt** trước (đặt `Enabled` thành `false`, cùng cách cập nhật như mục 5.2), chờ thay đổi triển khai xong, rồi mới xoá được. Sau đó xoá OAC và bucket:

```bash
aws cloudfront get-distribution-config --id $D > dist.json
python3 -c "import json; d=json.load(open('dist.json')); c=d['DistributionConfig']; c['Enabled']=False; json.dump(c, open('dist-off.json','w'))"
aws cloudfront update-distribution --id $D --distribution-config file://dist-off.json \
  --if-match $(python3 -c "import json; print(json.load(open('dist.json'))['ETag'])") \
  --query "Distribution.{Status:Status,Enabled:DistributionConfig.Enabled}"
aws cloudfront wait distribution-deployed --id $D          # khoảng 3 phút
aws cloudfront delete-distribution --id $D --if-match $(aws cloudfront get-distribution-config --id $D --query ETag --output text)
OAC=E39262RNT2D82W
aws cloudfront delete-origin-access-control --id $OAC --if-match $(aws cloudfront get-origin-access-control --id $OAC --query ETag --output text)
aws s3 rb s3://$W --force
```

```
{
    "Status": "InProgress",
    "Enabled": false
}
delete: s3://todo-web-111122223333-ap-southeast-1-an/index.html
delete: s3://todo-web-111122223333-ap-southeast-1-an/assets/style.css
delete: s3://todo-web-111122223333-ap-southeast-1-an/404.html
delete: s3://todo-web-111122223333-ap-southeast-1-an/assets/app.js
remove_bucket: todo-web-111122223333-ap-southeast-1-an
```

Trên console, các bước tương ứng là nút **Disable**, chờ, rồi **Delete**. Bucket này không bật versioning nên `rb --force` xoá được ngay (khác với Bài 23).

Stack Terraform thì tự lo các bước tắt và xoá:

```bash
terraform -chdir=infra/web destroy
```

```
aws_route53_record.web["AAAA"]: Destruction complete after 32s
aws_route53_record.web["A"]: Destruction complete after 32s
aws_cloudfront_distribution.web: Destruction complete after 3m19s
aws_acm_certificate_validation.web: Destruction complete after 0s
aws_cloudfront_origin_access_control.web: Destruction complete after 0s
aws_s3_bucket.web: Destruction complete after 1s
aws_route53_record.cert_validation["todo.example.com"]: Destruction complete after 32s
aws_acm_certificate.web: Destruction complete after 1s
...
Destroy complete! Resources: 14 destroyed.
```

Bản ghi DNS bị xoá trước, rồi distribution (Terraform tự tắt và chờ, hơn 3 phút), rồi mới tới chứng chỉ: ACM không cho xoá chứng chỉ khi distribution còn dùng nó (Bài 22 đã gặp lỗi `ResourceInUseException`). Kiểm tra lần cuối:

```bash
aws cloudfront list-distributions --query "DistributionList.Items[].Id"
aws route53 list-resource-record-sets --hosted-zone-id Z02464652Y9U835DDUAP6 --query "ResourceRecordSets[].Type" --output text
aws s3api list-buckets --query "Buckets[?starts_with(Name, \`todo-\`)].Name"
```

```
null
NS	SOA
[]
```

Không còn distribution nào, hosted zone chỉ còn hai bản ghi mặc định, và không còn bucket nào của lab S3. Hosted zone được **giữ lại** cho Bài 27.

#### Tóm tắt

- Frontend sau khi build chỉ là file tĩnh. Cách khuyến nghị là để file trong một **bucket đóng kín** và phục vụ qua **CloudFront**, không dùng S3 website endpoint (chỉ HTTP, bucket phải công khai).
- **OAC** cho CloudFront ký request tới S3 bằng SigV4. Bucket policy cho phép principal `cloudfront.amazonaws.com` với điều kiện `AWS:SourceArn` là ARN của distribution. OAI là cơ chế cũ, không hỗ trợ SSE-KMS.
- **Default root object** cần đặt để `/` trả `index.html`; thiếu nó sẽ nhận 403. Key không tồn tại cũng trả 403 vì CloudFront không có `s3:ListBucket`; dùng **custom error response** để đổi thành trang 404 (hoặc thành `index.html` cho SPA).
- Cache do **cache policy** và header `Cache-Control` của origin quyết định; header `x-cache` cho biết Hit hay Miss. Khi triển khai: HTML `no-cache`, CSS/JS có mã băm trong tên với TTL dài, và **invalidation** cho trường hợp đặc biệt (1.000 đường dẫn miễn phí mỗi tháng).
- Tên miền riêng cần ba thứ: `aliases` trên distribution, chứng chỉ ACM ở **`us-east-1`**, và bản ghi **Alias** A/AAAA trong Route 53.
- **Response headers policy** thêm HSTS và các header bảo mật mà không phải sửa code. **Price class** giới hạn nhóm POP để giảm chi phí.
- Mỗi thay đổi distribution mất vài phút để triển khai. Sửa bằng CLI cần gửi cả cấu hình kèm `--if-match ETag`. Muốn xoá phải **tắt** trước.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Website tĩnh trên S3, cần HTTPS và tên miền riêng" | **CloudFront** + ACM + Route 53 Alias |
| "Người dùng chỉ được truy cập file qua CloudFront, không được gọi thẳng S3" | **OAC** + bucket policy với `AWS:SourceArn` (hệ thống cũ: OAI) |
| "Bucket mã hoá SSE-KMS, CloudFront đọc bị lỗi" | Dùng **OAC** (OAI không hỗ trợ SSE-KMS), thêm quyền KMS cho CloudFront |
| "Chứng chỉ cho CloudFront" | ACM ở **us-east-1** |
| "Vào trang chủ nhận AccessDenied" | **Default root object** |
| "SPA: tải lại trang ở đường dẫn con nhận 403/404" | **Custom error response** 403/404 thành `/index.html` với mã 200 |
| "Triển khai xong nhưng người dùng vẫn thấy bản cũ" | **Invalidation**, hoặc đặt tên file theo phiên bản (cache busting) |
| "Giảm chi phí CloudFront, người dùng chỉ ở Bắc Mỹ và châu Âu" | **Price class** 100 |
| "Chặn người dùng từ một số quốc gia" | **Geo restriction** của CloudFront |
| "Chỉ người dùng đã trả tiền được tải video" | **Signed URL** (một file) hoặc **signed cookie** (nhiều file) của CloudFront |
| "Tăng tốc ứng dụng TCP/UDP không phải HTTP, cần IP tĩnh" | **Global Accelerator**, không phải CloudFront |
| "Tự động chuyển sang origin dự phòng khi origin chính lỗi" | **Origin group** (origin failover) |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty phục vụ trang web tĩnh từ S3 qua CloudFront. Đội bảo mật phát hiện người dùng có thể tải file bằng cách gọi thẳng URL của S3, bỏ qua CloudFront. Cách nào ngăn điều này mà trang vẫn chạy?

- A. Bật S3 static website hosting và tắt Block Public Access.
- B. Tạo OAC, gắn vào origin của distribution, và đổi bucket policy chỉ cho phép `cloudfront.amazonaws.com` với điều kiện `AWS:SourceArn` là ARN của distribution.
- C. Bật Requester Pays trên bucket.
- D. Dùng presigned URL cho mọi file.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đây đúng là cấu hình của bài (mục 4): gọi thẳng S3 nhận 403, qua CloudFront nhận 200. A làm bucket công khai hơn. C bắt người tải trả tiền nhưng không chặn truy cập. D bắt mọi trang phải được ký riêng, không hợp với một trang web công khai.
</details>

**Câu 2.** Sau khi triển khai bản mới của một ứng dụng React, nhiều người dùng vẫn thấy giao diện cũ trong vài giờ. File `main.js` được ghi đè cùng tên và có `Cache-Control: max-age=86400`. Giải pháp lâu dài nào tốt nhất?

- A. Tạo invalidation `/*` sau mỗi lần triển khai.
- B. Đặt TTL của mọi file về 0.
- C. Đặt tên file JS và CSS theo mã băm nội dung với cache dài, và để `index.html` ở `no-cache`.
- D. Tắt CloudFront và phục vụ thẳng từ S3.

<details markdown="1">
<summary>Đáp án</summary>

**C.** File mới có tên mới nên không bao giờ trùng với bản sao cũ, kể cả trong cache của trình duyệt; HTML luôn được lấy mới nên trỏ tới tên mới ngay (mục 6.3 và 9). A chỉ xoá cache của CloudFront, không xoá cache của trình duyệt, và tốn phí khi vượt 1.000 đường dẫn mỗi tháng. B làm mất lợi ích của cache. D chậm hơn và buộc bucket công khai.
</details>

**Câu 3.** Một đội tạo CloudFront distribution với origin là bucket S3 riêng tư qua OAC. `https://dxxx.cloudfront.net/index.html` chạy tốt, nhưng `https://dxxx.cloudfront.net/` trả `AccessDenied`. Cần sửa gì?

- A. Thêm quyền `s3:ListBucket` cho CloudFront.
- B. Đặt Default root object là `index.html`.
- C. Bật static website hosting trên bucket.
- D. Đổi viewer protocol policy thành `allow-all`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Không có default root object, `/` được chuyển thành key rỗng (mục 5.2). A chỉ đổi lỗi thành 404, vẫn không trả trang chủ. C không liên quan khi origin là REST endpoint. D không liên quan tới đường dẫn.
</details>

**Câu 4.** Một SPA (single-page application) dùng router phía client với các đường dẫn như `/todos/42`. Khi người dùng tải lại trang ở đường dẫn đó, CloudFront trả 403 vì không có object `todos/42` trong bucket. Cách sửa nào đúng?

- A. Tạo một object rỗng cho mỗi đường dẫn có thể có.
- B. Thêm custom error response: mã 403 (và 404) trả `/index.html` với mã phản hồi 200.
- C. Đổi origin sang S3 website endpoint và mở bucket công khai.
- D. Đặt TTL bằng 0.

<details markdown="1">
<summary>Đáp án</summary>

**B.** CloudFront trả `index.html` cho mọi đường dẫn không có, router của SPA tự hiển thị đúng màn hình. Bài này dùng cùng cơ chế nhưng trả `404.html` với mã 404, vì trang không phải SPA (mục 7.3). A không khả thi. C bỏ HTTPS và làm bucket công khai. D không liên quan.
</details>

**Câu 5.** Một trang tin tức chỉ có độc giả ở Bắc Mỹ và châu Âu. Họ muốn giảm chi phí CloudFront mà vẫn giữ hiệu năng tốt cho độc giả của mình. Nên làm gì?

- A. Đổi price class thành `PriceClass_100`.
- B. Bật geo restriction chặn mọi quốc gia khác.
- C. Dùng S3 Transfer Acceleration.
- D. Tạo distribution riêng cho mỗi châu lục.

<details markdown="1">
<summary>Đáp án</summary>

**A.** `PriceClass_100` chỉ dùng POP ở Bắc Mỹ, châu Âu và Israel, nơi giá rẻ nhất; độc giả ở đó không bị ảnh hưởng. B chặn người dùng chứ không giảm giá theo POP, và độc giả ở nơi khác sẽ không đọc được. C dùng cho tải lên S3. D phức tạp hơn mà không rẻ hơn.
</details>

Frontend giờ đã chạy ở `https://todo.example.com`, nhưng todo vẫn chỉ nằm trong trình duyệt. Bài 27 sẽ nối frontend với todo API phía sau ALB: thêm một origin thứ hai và một cache behavior cho `/api/*` trên **cùng** distribution, để trình duyệt gọi API cùng tên miền mà không cần CORS.
