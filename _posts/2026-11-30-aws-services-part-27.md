---
layout: post
title:  "250. AWS cho backend developer (Bài 27: CloudFront phần 2: frontend và API chung một tên miền, cache policy, signed URL, CloudFront Functions)."
date:   2026-11-30 12:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CloudFront, ALB, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 27
---
Sau Bài 26, todo app có hai địa chỉ. Giao diện nằm ở `https://todo.example.com`, phục vụ bởi CloudFront từ một bucket S3. API nằm ở `https://api.example.com`, phục vụ bởi ALB và các máy EC2 từ Bài 18. Nhưng giao diện chưa gọi API: danh sách todo vẫn chỉ nằm trong `localStorage` của trình duyệt. Bài này nối hai phần lại với nhau.

Cách đầu tiên ai cũng nghĩ tới là cho JavaScript của trang gọi thẳng `https://api.example.com/api/todos`. Cách này chạy được, nhưng vì trang và API khác tên miền, trình duyệt áp dụng **CORS**: mỗi request `POST` có kèm JSON đều phải đi qua một request `OPTIONS` hỏi trước, API phải trả đúng các header cho phép, và cookie đăng nhập (Bài 36) sẽ phức tạp hơn nhiều. Cách gọn hơn là để **cùng một CloudFront distribution** phục vụ cả hai: đường dẫn `/api/*` đi tới ALB, mọi đường dẫn khác đi tới bucket. Với trình duyệt, chỉ có một tên miền `todo.example.com`, nên không còn CORS. Với API, ALB vẫn đứng sau như cũ, chỉ có thêm CloudFront ở phía trước.

Để làm được việc đó, bài này đi sâu hơn vào cách CloudFront quyết định gửi request tới đâu, cache cái gì và chuyển những gì cho origin. Sau đó ta dùng thêm hai tính năng mà đề thi hay hỏi: **signed URL** để chỉ người có quyền mới tải được một file, và **CloudFront Functions** để sửa request ngay tại POP mà không cần máy chủ nào.

> **Trong bài này**
> - **Bạn sẽ làm được:** thêm origin thứ hai (ALB) và cache behavior `/api/*` vào distribution của Bài 26 trên console; đọc và chọn đúng cache policy, origin request policy cho một API; gặp và sửa ba cấu hình sai có thật (API bị cache, `POST` bị chặn, trang lỗi che mất lỗi thật); chặn người dùng gọi thẳng ALB bằng managed prefix list và một header bí mật; tạo signed URL cho đường dẫn `/private/*`; viết một CloudFront Function cho đường dẫn đẹp; đưa tất cả vào Terraform.
> - **Thời gian:** khoảng 90 phút, trong đó khoảng 15 phút là chờ CloudFront deploy (mỗi lần sửa distribution mất khoảng một phút).
> - **Chi phí:** ALB và hai máy `t4g.micro` khoảng 0,05 USD mỗi giờ. CloudFront, CloudFront Functions và signed URL nằm trong free tier với lượng request của lab.
> - **Cần có:** hosted zone từ Bài 20, stack `infra/asg` (ALB, Auto Scaling, HTTPS) từ Bài 18 và 22, stack `infra/web` (frontend trên CloudFront) từ Bài 26.
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật) và D3 (hiệu năng). Đề hay hỏi: nhiều origin trong một distribution, cache behavior theo đường dẫn, chỉ cho CloudFront gọi origin (prefix list, custom header), signed URL và signed cookie, CloudFront Functions so với Lambda@Edge.

> **Thuật ngữ trong bài**
> - **Cache behavior**: một luật của distribution, gồm một **path pattern** (ví dụ `/api/*`) và cách xử lý request khớp với nó: gửi tới origin nào, cache thế nào, cho phép những method nào. Request không khớp luật nào đi theo **default behavior**.
> - **Cache key**: những thành phần của request mà CloudFront dùng để phân biệt hai bản sao trong cache. Mặc định chỉ gồm tên miền và đường dẫn; có thể thêm query string, header, cookie.
> - **Cache policy**: bộ cấu hình quyết định cache key và TTL.
> - **Origin request policy**: bộ cấu hình quyết định những header, cookie, query string nào được **chuyển tiếp** tới origin, ngoài những gì đã có trong cache key.
> - **Custom origin**: origin không phải bucket S3, ví dụ ALB hay một máy chủ bất kỳ có tên miền. CloudFront gọi nó bằng HTTP hoặc HTTPS như một client bình thường.
> - **Managed prefix list**: một danh sách dải IP có tên, do AWS duy trì, dùng được trong Security Group thay cho từng dải IP. Danh sách `com.amazonaws.global.cloudfront.origin-facing` chứa các IP mà CloudFront dùng để gọi origin.
> - **Signed URL**: URL kèm chữ ký và thời hạn, do server của bạn tạo bằng một private key. CloudFront chỉ trả file khi chữ ký hợp lệ và chưa hết hạn.
> - **Key group**: nhóm các public key mà CloudFront dùng để kiểm tra chữ ký của signed URL.
> - **CloudFront Functions**: các hàm JavaScript rất ngắn chạy ngay tại POP, trước khi CloudFront xem cache (viewer request) hoặc trước khi trả kết quả (viewer response).

#### 1. Một distribution phục vụ nhiều origin

Trước khi bấm gì, cần hiểu CloudFront chọn đường đi cho một request ra sao. Phần này trả lời ba câu hỏi: request đi tới origin nào, CloudFront có được cache câu trả lời không, và những gì của request được chuyển tới origin.

##### 1.1. Cache behavior: request đi tới đâu

Ở Bài 26, distribution chỉ có một origin (bucket) và một **default behavior**, nên mọi request đều đi tới bucket. Một distribution có thể có nhiều origin và nhiều **cache behavior**. Mỗi behavior có một **path pattern**, ví dụ `/api/*` hay `*.jpg`, và một số thứ tự ưu tiên. Khi request tới, CloudFront so đường dẫn với các pattern theo thứ tự từ 0 trở đi, dùng behavior **đầu tiên** khớp, và nếu không khớp pattern nào thì dùng default behavior (pattern `*`, luôn đứng cuối).

Khi xong bài, distribution sẽ có ba behavior như hình dưới. Request `GET /api/todos` khớp `/api/*` nên đi tới ALB. Request `GET /private/report.txt` khớp `/private/*` nên đi tới bucket, nhưng chỉ khi có signed URL hợp lệ. Mọi request còn lại, như `/`, `/about` hay `/assets/app.js`, đi theo default behavior tới bucket.

![Trình duyệt gọi todo.example.com; CloudFront có ba behavior: /api/* tới ALB, /private/* và default tới bucket S3]({{ site.baseurl }}/assets/images/post_250/one-domain.svg)

Có hai điều dễ nhầm. Thứ nhất, CloudFront **không bỏ** phần đường dẫn đã khớp: request `/api/todos` tới ALB vẫn là `/api/todos`, không phải `/todos`. Todo API của ta vốn đã nằm dưới `/api/` nên không có gì phải sửa; nếu API của bạn không có tiền tố đó, bạn cần thêm nó vào route của API, hoặc dùng một CloudFront Function để đổi đường dẫn. Thứ hai, pattern phân biệt chữ hoa và chữ thường, và `/api/*` không khớp với chính `/api` (không có dấu `/` ở cuối).

##### 1.2. Cache policy và origin request policy

Mỗi behavior gắn với hai bộ cấu hình, và hiểu sai hai bộ này là nguồn gốc của hầu hết lỗi khi đặt API sau CloudFront.

**Cache policy** quyết định hai việc. Việc thứ nhất là **cache key**: những phần nào của request được dùng để phân biệt hai bản sao. Nếu cache key chỉ có đường dẫn, thì `GET /api/todos` của người dùng A và của người dùng B được coi là **cùng một** request, và người B có thể nhận danh sách của người A. Việc thứ hai là **TTL**: bản sao được dùng bao lâu. AWS có sẵn vài cache policy (gọi là *managed policy*), hai cái hay dùng nhất là:

| Managed cache policy | Cache key | TTL mặc định | Dùng cho |
|---|---|---|---|
| `CachingOptimized` | Đường dẫn (không có header, cookie, query string) | 1 ngày, tối đa 1 năm, tôn trọng `Cache-Control` của origin | File tĩnh: HTML, CSS, JS, ảnh |
| `CachingDisabled` | Không cache | 0 | API, nội dung khác nhau theo từng người dùng |

**Origin request policy** quyết định những header, cookie và query string nào được **chuyển tới origin**. Điểm quan trọng là những gì nằm trong cache key thì luôn được chuyển tới origin; origin request policy chỉ **thêm** vào danh sách đó. Với `CachingDisabled`, cache key trống, nên nếu không gắn origin request policy, origin sẽ không nhận được query string, cookie hay header `Authorization` của người dùng. Hai managed policy hay dùng cho API là:

| Managed origin request policy | Chuyển tới origin | Dùng khi |
|---|---|---|
| `AllViewer` | Mọi header (kể cả `Host`), mọi cookie, mọi query string | Origin cần biết người dùng đã gõ tên miền nào |
| `AllViewerExceptHostHeader` | Như trên, trừ `Host`; origin nhận `Host` là tên miền của chính origin | Origin là ALB, API Gateway hay Lambda function URL có tên miền riêng. Đây là lựa chọn của bài |

Mục 4.3 sẽ giải thích vì sao header `Host` đáng được để ý riêng.

##### 1.3. CloudFront trước một API thì được gì

Đặt CloudFront trước API không chỉ để bỏ CORS. Kết nối TLS từ người dùng kết thúc ở POP gần họ, nên bắt tay TLS nhanh hơn, còn đoạn từ POP về Singapore đi trên mạng của AWS và được CloudFront giữ kết nối sẵn. API có một lớp chắn phía trước: có thể gắn **AWS WAF** (Bài 37) và được **AWS Shield Standard** chống DDoS tầng mạng miễn phí. Đổi lại, có thêm một tầng phải hiểu và cấu hình đúng, và mỗi thay đổi cấu hình cần khoảng một phút để deploy tới mọi POP.

#### 2. Chuẩn bị

Phần này dựng lại điểm xuất phát: hai stack của các bài trước, một tên miền cho ALB, và một bản frontend mới biết gọi API.

##### 2.1. Hai stack và tên api.example.com

Nếu đã dọn ở cuối Bài 22 và 26, tạo lại hai stack. Stack `infra/asg` tạo ALB, Auto Scaling group với hai máy chạy todo API, và listener HTTPS với chứng chỉ ACM cho `api.example.com`. Stack `infra/web` tạo bucket, distribution và tên `todo.example.com`:

```bash
terraform -chdir=infra/asg apply
terraform -chdir=infra/web apply
```

Bản ghi Alias `api.example.com` của Bài 20 được tạo bằng tay, và mỗi lần stack `infra/asg` tạo lại ALB, bản ghi đó lại trỏ vào một ALB đã bị xoá. Từ bài này, bản ghi nằm trong stack `infra/web`, file `api-dns.tf`, vì chính distribution sẽ gọi ALB qua tên đó. Terraform đọc ALB đang có bằng data source theo tên:

```hcl
# Bài 27: api.<domain> trỏ vào ALB của stack infra/asg (Bài 18, 22).
# CloudFront sẽ gọi ALB qua đúng tên này, vì chứng chỉ của ALB cấp cho api.<domain>.
data "aws_lb" "api" {
  name = "todo-asg-tf-alb"
}

resource "aws_route53_record" "api" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "api.${var.domain}"
  type    = "A"

  alias {
    name                   = data.aws_lb.api.dns_name
    zone_id                = data.aws_lb.api.zone_id
    evaluate_target_health = true
  }
}
```

Vì sao CloudFront phải gọi ALB bằng `api.example.com` mà không dùng tên mặc định của ALB (`todo-asg-tf-alb-....elb.amazonaws.com`)? Vì origin dùng HTTPS, và CloudFront kiểm tra chứng chỉ của origin: tên trong chứng chỉ phải khớp với tên mà CloudFront gọi. Chứng chỉ của ALB cấp cho `api.example.com`, nên đó là tên phải dùng. Nếu gọi bằng tên `elb.amazonaws.com`, CloudFront sẽ từ chối kết nối và trả 502.

##### 2.2. Frontend gọi API

File `assets/app.js` của frontend được viết lại để gọi API qua đường dẫn tương đối `/api/...`. Trình duyệt gửi request tới chính tên miền của trang, nên không cần cấu hình CORS:

```javascript
// Bài 27: frontend gọi todo API qua cùng tên miền, đường dẫn /api/*.
// Không ghi tên miền của API: trình duyệt gửi tới chính trang đang mở, nên không cần CORS.
const list = document.getElementById("list");
const status = document.getElementById("status");

async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`${options?.method || "GET"} ${path}: HTTP ${res.status}`);
  return res.json();
}

async function render() {
  try {
    const todos = await api("/api/todos");
    list.innerHTML = "";
    for (const t of todos) {
      const li = document.createElement("li");
      li.textContent = t.title;
      list.appendChild(li);
    }
    const info = await api("/api/info");
    status.textContent = `API ${info.version} · máy ${info.host}`;
  } catch (err) {
    status.textContent = `Lỗi: ${err.message}`;
  }
}

document.getElementById("form").onsubmit = async (e) => {
  e.preventDefault();
  const input = document.getElementById("title");
  try {
    await api("/api/todos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: input.value }),
    });
    input.value = "";
  } catch (err) {
    status.textContent = `Lỗi: ${err.message}`;
  }
  render();
};

render();
```

`index.html` đổi số phiên bản thành v3 và thêm một dòng `<p class="meta" id="status">` để hiện máy nào đã trả lời. Tôi cũng thêm một trang `about.html` đơn giản, dùng ở mục 8. Chạy lại `terraform -chdir=infra/web apply` để tải các file mới lên bucket.

##### 2.3. Điểm xuất phát

Trước khi sửa distribution, ghi lại tình trạng hiện tại. API trả lời khi gọi thẳng qua ALB, trang chủ chạy, nhưng `/api/todos` gọi qua CloudFront thì sao?

```bash
curl -s https://api.example.com/api/info
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" https://todo.example.com/
curl -s -i https://todo.example.com/api/todos | head
```

```
{"version": "v2", "host": "ip-10-0-11-187.ap-southeast-1.compute.internal", "attachments": false}
200 text/html; charset=utf-8
HTTP/2 404 
content-type: text/html; charset=utf-8
server: AmazonS3
x-cache: Error from cloudfront
<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Không tìm thấy</title><link rel="stylesheet" href="/assets/style.css"></head>
<body><main><h1>404</h1><p>Không có trang này. <a href="/">Về trang chủ</a></p></main></body>
</html>
```

`server: AmazonS3` cho thấy request `/api/todos` đi tới **bucket**, vì distribution chỉ có default behavior. Bucket không có key `api/todos`, và custom error response của Bài 26 đổi lỗi đó thành trang 404. Trên trình duyệt, trang hiện đúng lỗi này:

![Trang todo hiện dòng Lỗi: GET /api/todos: HTTP 404]({{ site.baseurl }}/assets/images/post_250/web-01-api-404.jpg)

#### 3. Thêm origin và behavior trên console

Như các bài trước, tôi làm trên console trước để thấy từng tùy chọn, rồi mới đưa vào Terraform ở mục 5. Distribution là cái Terraform đã tạo ở Bài 26; sửa nó trên console sẽ tạm thời làm code và thực tế khác nhau, và mục 5 sẽ cho thấy Terraform phát hiện điều đó.

##### 3.1. Tạo origin cho ALB

Mở distribution, tab **Origins**, bấm **Create origin**. Ô **Origin domain** có danh sách gợi ý các bucket và ALB trong tài khoản, nhưng đừng chọn ALB từ danh sách: nó điền tên `elb.amazonaws.com`, không khớp chứng chỉ (mục 2.1). Gõ `api.example.com`:

![Form Create origin: Origin domain api.example.com, Protocol HTTPS only, cổng 443, TLSv1.2]({{ site.baseurl }}/assets/images/post_250/console-01-origin-domain.jpg)

Phần dưới đặt tên cho origin, và có hai tùy chọn sẽ dùng sau:

![Name alb-api, Enable origin mutual TLS tắt, Add custom header, Enable Origin Shield No]({{ site.baseurl }}/assets/images/post_250/console-02-origin-name.jpg)

Mục **Additional settings** chứa các thời gian chờ. Giá trị mặc định hợp với todo API:

![Connection attempts 3, Connection timeout 10, Response timeout 30, Keep-alive timeout 5]({{ site.baseurl }}/assets/images/post_250/console-03-origin-timeouts.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Origin domain | Tên CloudFront dùng để gọi origin, đồng thời là tên được kiểm tra trên chứng chỉ | `api.example.com` | Luôn là tên có trong chứng chỉ của origin |
| Protocol | CloudFront gọi origin bằng HTTP, HTTPS, hay theo giao thức người dùng dùng | **HTTPS only** | HTTP only chỉ khi origin không có chứng chỉ, và khi đó đoạn từ POP tới origin không được mã hoá |
| Minimum Origin SSL protocol | Phiên bản TLS thấp nhất khi gọi origin | TLSv1.2 | Chỉ hạ xuống khi origin là hệ thống cũ không hỗ trợ TLS 1.2 |
| Name | Tên nội bộ của origin, behavior chọn origin theo tên này | `alb-api` | Đặt tên dễ hiểu, không đổi được sau khi tạo |
| Origin mutual TLS | Origin đòi CloudFront xuất trình chứng chỉ client | Tắt | Khi origin cần xác thực chắc chắn rằng người gọi là CloudFront |
| Add custom header | Header CloudFront gắn vào **mọi** request gửi tới origin | Chưa thêm (mục 6.3) | Dùng để origin nhận ra request đến từ distribution của bạn |
| Origin Shield | Thêm một tầng cache trung tâm trước origin | No | Khi nhiều POP cùng gọi origin cho cùng một nội dung được cache; API không cache nên không có lợi |
| Connection attempts / timeout | Số lần thử và thời gian chờ khi mở kết nối tới origin | 3 lần, 10 giây | Giảm để lỗi trả về nhanh hơn, hoặc để origin group chuyển sang origin dự phòng sớm hơn |
| Response timeout | Thời gian chờ origin trả lời | 30 giây | Tăng nếu API có request chạy lâu (console cho tối đa 120 giây) |
| Keep-alive timeout | CloudFront giữ kết nối nhàn rỗi tới origin bao lâu để dùng lại | 5 giây | Tăng lên cho API nhiều request, nhưng phải nhỏ hơn idle timeout của ALB (mặc định 60 giây), nếu không ALB có thể đóng kết nối đúng lúc CloudFront đang dùng |

Bấm **Create origin**. Origin mới chưa được dùng: chưa có behavior nào trỏ tới nó.

##### 3.2. Tạo behavior /api/*

Tab **Behaviors**, bấm **Create behavior**. Gõ path pattern `/api/*` và chọn origin `alb-api`:

![Create behavior: Path pattern /api/*, origin alb-api, Compress objects automatically Yes, Viewer protocol policy Redirect HTTP to HTTPS]({{ site.baseurl }}/assets/images/post_250/console-04-behavior-path.jpg)

Kéo xuống, console đã tự chọn sẵn một số giá trị cho pattern này. Phần method cho phép đủ 7 method:

![Allowed HTTP methods GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE; Cache HTTP methods OPTIONS chưa tích; Restrict viewer access No]({{ site.baseurl }}/assets/images/post_250/console-05-behavior-methods.jpg)

Và gợi ý cache policy `CachingDisabled` cùng origin request policy `AllViewer`, có nhãn *Recommended for path pattern*:

![Cache policy CachingDisabled và Origin request policy AllViewer, cả hai có nhãn Recommended for path pattern]({{ site.baseurl }}/assets/images/post_250/console-06-behavior-policies.jpg)

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Path pattern | Đường dẫn mà behavior này xử lý | `/api/*` | Theo cách API của bạn đặt tiền tố |
| Compress objects automatically | CloudFront nén gzip/brotli câu trả lời nếu trình duyệt hỗ trợ | Yes | Tắt khi origin đã tự nén, hoặc nội dung là ảnh/video đã nén sẵn |
| Viewer protocol policy | Xử lý request HTTP từ người dùng | Redirect HTTP to HTTPS | HTTPS only nếu muốn từ chối hẳn HTTP. Với API, client gửi `POST` qua HTTP sẽ bị chuyển hướng và thường mất body, nên client phải dùng HTTPS ngay từ đầu |
| Allowed HTTP methods | Method nào được đi qua CloudFront | Cả 7 method | `GET, HEAD` cho nội dung tĩnh; API cần đủ để nhận `POST`, `PUT`, `DELETE` |
| Cache HTTP methods: OPTIONS | Có cache câu trả lời của `OPTIONS` (preflight CORS) không | Không tích | Tích khi API dùng CORS và muốn giảm số preflight tới origin |
| Allow gRPC requests over HTTP/2 | Cho phép gRPC đi qua | Không tích | Khi origin là dịch vụ gRPC |
| Restrict viewer access | Bắt buộc signed URL hoặc signed cookie | No | Yes cho nội dung riêng tư (mục 7) |
| Cache policy | Cache key và TTL | `CachingDisabled` | Một API có endpoint đọc công khai, giống nhau cho mọi người, có thể dùng một cache policy riêng với TTL ngắn |
| Origin request policy | Header, cookie, query string được chuyển tới origin | `AllViewer` (console gợi ý). Mục 4.3 sẽ đổi sang `AllViewerExceptHostHeader` | Xem mục 4.3 |
| Response headers policy | Header thêm vào câu trả lời | Không chọn | Thêm HSTS hoặc CORS cho API nếu cần |
| Function associations | Hàm chạy tại POP cho behavior này | Không có | Mục 8 gắn một hàm vào default behavior |

Bấm **Create behavior**. Console hiện *Successfully created new cache behavior /api/\** và distribution chuyển sang trạng thái *Deploying*.

##### 3.3. Thử qua CloudFront

Chờ distribution deploy xong (khoảng một phút) rồi gọi lại đường dẫn lúc nãy trả 404:

```bash
aws cloudfront wait distribution-deployed --id $D
curl -s -i https://todo.example.com/api/todos
```

```
HTTP/2 200 
content-type: application/json; charset=utf-8
access-control-allow-origin: *
server: BaseHTTP/0.6 Python/3.9.25
x-cache: Miss from cloudfront
x-amz-cf-pop: HKG62-P1

[]
```

Lần này `server` là máy chủ Python của todo API, tức request đã đi tới ALB. `x-cache: Miss` vì behavior không cache, và `x-amz-cf-pop` cho biết POP ở Hồng Kông đã phục vụ request. Thêm một todo bằng `POST` rồi gọi `/api/info` vài lần:

```bash
curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Viết Bài 27"}'
for i in 1 2 3; do curl -s https://todo.example.com/api/info; echo; done
```

```
{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}
{"version": "v2", "host": "ip-10-0-11-187.ap-southeast-1.compute.internal", "attachments": false}
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
```

`POST` đi qua được, và `/api/info` lần lượt do hai máy trả lời: ALB vẫn chia request như Bài 18. Trên trình duyệt, trang hiện todo vừa thêm và máy đã trả lời:

![Trang todo phiên bản v3 hiện todo Viết Bài 27 và dòng API v2 · máy ip-10-0-10-120]({{ site.baseurl }}/assets/images/post_250/web-02-api-ok.jpg)

Nhưng gọi danh sách vài lần thì thấy một vấn đề không liên quan tới CloudFront:

```bash
for i in 1 2 3 4; do curl -s https://todo.example.com/api/todos; echo; done
```

```
[{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}]
[]
[{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}]
[]
```

Danh sách lúc có lúc không. Todo API vẫn lưu dữ liệu vào một file JSON **trên đĩa của từng máy**, nên todo chỉ nằm trên máy đã nhận request `POST`. Khi chỉ có một máy (Bài 12), điều này không lộ ra; khi ALB chia request cho hai máy, mỗi máy có một danh sách riêng. Đây là lý do phần dữ liệu phải chuyển ra một nơi dùng chung, và Bài 28 sẽ chuyển nó sang **RDS PostgreSQL**.

#### 4. Ba cấu hình sai và cách nhận ra

Cấu hình console gợi ý đã chạy. Phần này cố ý đổi sang các cấu hình sai hay gặp, để thấy triệu chứng thật của từng lỗi. Tôi đổi bằng CLI cho nhanh: lấy cấu hình hiện tại, sửa bằng một đoạn Python ngắn, gửi lại kèm ETag (cùng cách Bài 26 đã dùng). Đoạn Python `set-api-policy.py` đổi hai policy của behavior `/api/*`:

```python
# Đổi cache policy / origin request policy của behavior /api/*.
# Dùng: python3 set-api-policy.py dist.json <cache-policy-id> <origin-request-policy-id> > dist-new.json
import json, sys
d = json.load(open(sys.argv[1]))
cfg = d["DistributionConfig"]
for b in cfg["CacheBehaviors"]["Items"]:
    if b["PathPattern"] == "/api/*":
        b["CachePolicyId"] = sys.argv[2]
        b["OriginRequestPolicyId"] = sys.argv[3]
json.dump(cfg, sys.stdout)
```

Policy được tham chiếu bằng ID. ID của các managed policy giống nhau ở mọi tài khoản, và xem được bằng CLI:

```bash
aws cloudfront list-cache-policies --type managed --query "CachePolicyList.Items[].CachePolicy.[Id,CachePolicyConfig.Name]" --output text
aws cloudfront list-origin-request-policies --type managed --query "OriginRequestPolicyList.Items[].OriginRequestPolicy.[Id,OriginRequestPolicyConfig.Name]" --output text
```

```
658327ea-f89d-4fab-a63d-7e88639e58f6	Managed-CachingOptimized
4135ea2d-6df8-44a3-9df3-4b5a84be39ad	Managed-CachingDisabled
b2884449-e4de-46a7-ac36-70bc7f1ddd6d	Managed-CachingOptimizedForUncompressedObjects
...
83da9c7e-98b4-4e11-a168-04f0df8e2c65	UseOriginCacheControlHeaders
4cc15a8a-d715-48a4-82b8-cc0b614638fe	UseOriginCacheControlHeaders-QueryStrings
acba4595-bd28-49b8-b9fe-13317c0390fa	Managed-UserAgentRefererHeaders
216adef6-5c7f-47e4-b989-5492eafa07d3	Managed-AllViewer
88a5eaf4-2fd4-4709-b370-b4c650ea3fcf	Managed-CORS-S3Origin
59781a5b-3903-41f3-afcb-af62929ccde1	Managed-CORS-CustomOrigin
33f36d7e-f396-46d9-90e0-52428a34d9dc	Managed-AllViewerAndCloudFrontHeaders-2022-06
b689b0a8-53d0-40ab-baf2-68738e2966ac	Managed-AllViewerExceptHostHeader
bf0718e1-ba1e-49d1-88b1-f726733018ae	Managed-HostHeaderOnly
```

##### 4.1. API bị cache

Lỗi đầu tiên là dùng cho API cùng cache policy với file tĩnh, `CachingOptimized`. Điều này hay xảy ra khi tạo behavior bằng tay và giữ nguyên cache policy mặc định:

```bash
aws cloudfront get-distribution-config --id $D > dist.json
python3 set-api-policy.py dist.json 658327ea-f89d-4fab-a63d-7e88639e58f6 216adef6-5c7f-47e4-b989-5492eafa07d3 > dist-new.json
aws cloudfront update-distribution --id $D --distribution-config file://dist-new.json \
  --if-match $(python3 -c "import json; print(json.load(open('dist.json'))['ETag'])") --query "Distribution.Status"
aws cloudfront wait distribution-deployed --id $D
for i in 1 2 3 4; do curl -s -D - https://todo.example.com/api/info | grep -iE "^x-cache|^\{"; echo; done
```

```
"InProgress"
x-cache: Miss from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}

x-cache: Hit from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}

x-cache: Hit from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}

x-cache: Hit from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
```

Chỉ lần đầu là `Miss`; ba lần sau là `Hit` và luôn cùng một máy, vì câu trả lời đến từ cache của POP, không tới ALB. Với `/api/info`, đó chỉ là thông tin sai. Với danh sách todo, hậu quả rõ hơn:

```bash
curl -s -D - https://todo.example.com/api/todos | grep -iE "^x-cache|^\["
curl -s -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Thử cache"}'
curl -s -D - https://todo.example.com/api/todos | grep -iE "^x-cache|^\["
curl -s -D - https://todo.example.com/api/todos | grep -iE "^x-cache|^\["
```

```
x-cache: Miss from cloudfront
[{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}]
{"id": 1, "title": "Thử cache", "created_at": 1797138453}
x-cache: Miss from cloudfront
[{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}]
x-cache: Hit from cloudfront
[{"id": 1, "title": "Viết Bài 27", "created_at": 1797138354}]
```

`POST` thành công (todo "Thử cache" được lưu), nhưng danh sách sau đó vẫn là bản cũ, và từ giờ sẽ là bản cũ cho tới khi hết TTL một ngày. Kết quả này còn có thêm vấn đề hai máy của mục 3.3 (lần `Miss` thứ hai đi tới máy kia), nhưng `Hit` cuối cùng là do cache. Tệ hơn, cache key của `CachingOptimized` chỉ có đường dẫn, nên khi API có đăng nhập, người dùng B sẽ nhận danh sách đã cache của người dùng A.

Cách nhận ra loại lỗi này: header `x-cache: Hit from cloudfront` hoặc header `age` xuất hiện trên câu trả lời của API. Cách sửa: `CachingDisabled` cho mọi endpoint của API, và chỉ bật cache có chủ đích cho những endpoint công khai, giống nhau với mọi người.

##### 4.2. POST bị chặn, nhưng lỗi hiện ra là 404

Lỗi thứ hai là để behavior của API chỉ cho phép `GET, HEAD`, lựa chọn đầu tiên trong danh sách và là lựa chọn đúng cho nội dung tĩnh. Đoạn `set-api-methods.py` đổi `AllowedMethods` của `/api/*` thành hai method đó; sau khi deploy, gửi `POST`:

```bash
curl -s -i -X POST https://todo.example.com/api/todos -H "Content-Type: application/json" -d '{"title": "Thử POST"}'
```

```
HTTP/2 404 
content-type: text/html; charset=utf-8
server: AmazonS3
x-cache: Error from cloudfront
...
<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Không tìm thấy</title><link rel="stylesheet" href="/assets/style.css"></head>
<body><main><h1>404</h1><p>Không có trang này. <a href="/">Về trang chủ</a></p></main></body>
</html>
```

Kết quả rất khó hiểu: một request tới API lại nhận trang 404 từ **S3**. Nếu chỉ nhìn kết quả này, người ta sẽ đi tìm lỗi ở route của API hoặc ở bucket, trong khi cả hai đều không liên quan.

Nguyên nhân nằm ở Bài 26. Khi đó, vì CloudFront không có quyền `s3:ListBucket`, S3 trả **403** cho key không tồn tại, nên ta thêm một **custom error response** đổi mọi lỗi 403 thành trang `/404.html` với mã 404:

```bash
aws cloudfront get-distribution-config --id $D --query "DistributionConfig.CustomErrorResponses"
```

```
{
    "Quantity": 1,
    "Items": [
        {
            "ErrorCode": 403,
            "ResponsePagePath": "/404.html",
            "ResponseCode": "404",
            "ErrorCachingMinTTL": 60
        }
    ]
}
```

Custom error response là cấu hình của **cả distribution**, không của riêng behavior nào. Nó bắt mọi lỗi 403, gồm cả 403 do chính CloudFront tạo ra (method không được phép, thiếu chữ ký ở mục 7) và 403 do API trả về (ví dụ khi người dùng không có quyền). Khi distribution chỉ phục vụ một bucket, điều này vô hại; khi có thêm API, nó che mất lỗi thật.

Cách sửa gọn là để S3 trả đúng **404** cho key không tồn tại, rồi đổi custom error response sang bắt 404. S3 chỉ trả 404 khi người gọi có quyền liệt kê bucket, nên bucket policy cần thêm `s3:ListBucket` cho CloudFront (mục 5.2 làm việc này bằng Terraform). Sau khi sửa, cùng request `POST` cho kết quả đúng:

```
HTTP/2 403 
server: CloudFront
content-type: text/html
x-cache: Error from cloudfront

<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">
<HTML><HEAD><META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=iso-8859-1">
<TITLE>ERROR: The request could not be satisfied</TITLE>
</HEAD><BODY>
<H1>403 ERROR</H1>
<H2>The request could not be satisfied.</H2>
<HR noshade size="1px">
This distribution is not configured to allow the HTTP request method that was used for this request. The distribution supports only cachable requests.
...
```

Giờ `server: CloudFront` và thông báo nói rõ lỗi: distribution không cho phép method này. Cách sửa lỗi gốc là cho behavior `/api/*` cho phép đủ 7 method, như console đã gợi ý.

Có một đánh đổi cần biết: custom error response bắt 404 cũng sẽ đổi lỗi 404 của API (ví dụ `GET /api/todos/999`) thành trang HTML. Mã trạng thái vẫn là 404 nên `app.js` vẫn xử lý đúng, nhưng body JSON của API bị thay. Nếu client cần body lỗi của API, cách triệt để là tách API ra một distribution riêng, hoặc chỉ dùng trang lỗi cho SPA bằng cách xử lý ở CloudFront Function thay vì custom error response.

##### 4.3. Header Host: AllViewer hay AllViewerExceptHostHeader

Cấu hình console gợi ý dùng `AllViewer`, tức CloudFront chuyển cả header `Host: todo.example.com` của người dùng tới ALB. Trong lab, cấu hình đó đã chạy (mục 3.3). Lý do là CloudFront chấp nhận chứng chỉ của origin nếu tên trong chứng chỉ khớp **hoặc** với tên origin (`api.example.com`) **hoặc** với header `Host` được chuyển tới. Chứng chỉ của ALB có tên `api.example.com`, khớp với tên origin, nên kết nối TLS thành công.

Dù vậy, tôi đổi sang `AllViewerExceptHostHeader`, vì `Host` sai sẽ gây lỗi ở những chỗ khác:

- Nếu ALB có listener rule theo tên miền (host-based routing, Bài 17), rule `host-header = api.example.com` sẽ không khớp request mang `Host: todo.example.com`, và request rơi vào default action.
- API Gateway, Lambda function URL và nhiều dịch vụ SaaS chọn khách hàng theo `Host`; nhận một `Host` lạ, chúng trả 403 hoặc 404.
- Ứng dụng tự tạo URL tuyệt đối (link trong email, header `Location` khi chuyển hướng) từ `Host` sẽ tạo ra tên sai, nếu nó không được viết để hiểu cả hai tên.

`AllViewerExceptHostHeader` vẫn chuyển mọi header khác, cookie và query string, chỉ để `Host` là tên của origin. Nếu ứng dụng vẫn cần biết tên miền của trang, có thể thêm một custom header ở origin (mục 3.1) mang giá trị `todo.example.com`. Áp dụng cấu hình cuối cùng:

```bash
python3 set-api-policy.py dist.json 4135ea2d-6df8-44a3-9df3-4b5a84be39ad b689b0a8-53d0-40ab-baf2-68738e2966ac > dist-new.json
# ... update-distribution và wait như trên
for i in 1 2 3 4; do curl -s -D - https://todo.example.com/api/info | grep -iE "^x-cache|^\{"; done
```

```
x-cache: Miss from cloudfront
{"version": "v2", "host": "ip-10-0-11-187.ap-southeast-1.compute.internal", "attachments": false}
x-cache: Miss from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
x-cache: Miss from cloudfront
{"version": "v2", "host": "ip-10-0-11-187.ap-southeast-1.compute.internal", "attachments": false}
x-cache: Miss from cloudfront
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
```

Mọi request đều `Miss` và hai máy lần lượt trả lời: CloudFront không cache, ALB chia request như bình thường.

#### 5. Đưa vào Terraform

Origin và behavior vừa tạo bằng console và CLI chưa có trong code. Lần `terraform apply` tiếp theo sẽ **xoá** chúng, vì Terraform đưa distribution về đúng như code mô tả. Phần này thêm chúng vào stack `infra/web`.

##### 5.1. Origin và behavior

Thêm hai data source cho managed policy, một khối `origin` và một khối `ordered_cache_behavior` vào `cloudfront.tf`:

```hcl
# Bài 27: hai policy cho API
data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_distribution" "web" {
  # ... như Bài 26

  # Bài 27: origin thứ hai là ALB, gọi qua api.<domain> và chỉ dùng HTTPS
  origin {
    origin_id   = "alb-api"
    domain_name = "api.${var.domain}"

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = 30
      origin_keepalive_timeout = 5
    }
  }

  # /api/* tới ALB: không cache, chuyển mọi header (trừ Host), cookie, query string
  ordered_cache_behavior {
    path_pattern             = "/api/*"
    target_origin_id         = "alb-api"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_except_host.id
  }

  default_cache_behavior {
    # ... như Bài 26
  }
}
```

Thứ tự các khối `ordered_cache_behavior` trong code chính là thứ tự ưu tiên (0, 1, 2...). `http_port = 80` là bắt buộc trong cú pháp, dù với `https-only` nó không được dùng. Chạy `plan` để so code với cấu hình console đang chạy:

```bash
terraform -chdir=infra/web plan
```

```
  ~ resource "aws_cloudfront_distribution" "web" {
      ~ comment                         = "todo frontend (Bai 26)" -> "todo frontend + API (Bai 27)"
...
Plan: 0 to add, 2 to change, 0 to destroy.
```

Khác biệt duy nhất của distribution là dòng `comment` tôi vừa đổi trong code: origin và behavior trong code khớp từng giá trị với những gì đã làm trên console. Thay đổi thứ hai là bucket policy, được tính lại vì nó phụ thuộc vào distribution; nội dung không đổi.

##### 5.2. Sửa custom error response

Sửa lỗi của mục 4.2 trong code. Bucket policy trong `main.tf` thêm một statement cho phép liệt kê bucket, với cùng điều kiện `AWS:SourceArn`:

```hcl
  # Bài 27: cho CloudFront quyền liệt kê bucket. Khi đó key không tồn tại trả 404
  # thay vì 403, và custom error response chỉ cần bắt 404.
  statement {
    sid       = "AllowCloudFrontList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.web.arn]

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
```

Chú ý `resources` là ARN của **bucket** (không có `/*`), vì `ListBucket` là quyền trên bucket, còn `GetObject` là quyền trên object. Trong `cloudfront.tf`, custom error response đổi từ 403 sang 404:

```hcl
  # Bài 27: custom error response áp dụng cho MỌI behavior, kể cả /api/*.
  # Bắt 403 sẽ che mất lỗi 403 thật của CloudFront (method không cho phép, thiếu chữ ký)
  # và của API. Nay bucket trả 404 cho key không tồn tại (xem AllowCloudFrontList),
  # nên chỉ cần bắt 404.
  custom_error_response {
    error_code            = 404
    response_code         = 404
    response_page_path    = "/404.html"
    error_caching_min_ttl = 60
  }
```

Cho CloudFront quyền liệt kê có làm lộ danh sách file không? Không: CloudFront chỉ dùng quyền này để S3 biết trả 404, và không có đường dẫn nào của distribution trả về danh sách key.

##### 5.3. Terraform thấy thay đổi ngoài code

Ở mục 4.2, tôi đã đổi `AllowedMethods` bằng CLI. Nếu thay đổi đó chưa được sửa lại, `plan` sẽ chỉ ra ngay:

```
      ~ ordered_cache_behavior {
          ~ allowed_methods            = [
              + "DELETE",
              + "OPTIONS",
              + "PATCH",
              + "POST",
              + "PUT",
                # (2 unchanged elements hidden)
            ]
```

Dấu `+` nghĩa là code có năm method mà thực tế đang thiếu, và `apply` sẽ thêm lại chúng. Đây là lợi ích của việc giữ hạ tầng trong code: thay đổi tay, dù trên console hay CLI, đều lộ ra ở lần `plan` tiếp theo. Chạy `apply`, rồi `plan` lần nữa:

```bash
terraform -chdir=infra/web apply
terraform -chdir=infra/web plan -detailed-exitcode >/dev/null; echo "plan exit=$?"
```

```
Apply complete! Resources: 0 added, 2 changed, 0 destroyed.
plan exit=0
```

#### 6. Không cho gọi thẳng ALB

API giờ có CloudFront đứng trước, nhưng ALB vẫn mở ra Internet. Ai biết tên `api.example.com` (hoặc tên `elb.amazonaws.com` của ALB) vẫn gọi thẳng được, bỏ qua mọi thứ ta sẽ đặt ở CloudFront sau này, như WAF:

```bash
curl -s https://api.example.com/api/info
```

```
{"version": "v2", "host": "ip-10-0-10-120.ap-southeast-1.compute.internal", "attachments": false}
```

Phần này đóng đường đó bằng hai lớp, mỗi lớp chặn một trường hợp khác nhau.

##### 6.1. Lớp 1: Security Group chỉ nhận IP của CloudFront

CloudFront gọi origin từ một tập dải IP cố định do AWS công bố. AWS gói tập đó thành managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, có sẵn ở mọi region:

```bash
aws ec2 describe-managed-prefix-lists --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
  --query "PrefixLists[0].[PrefixListId,MaxEntries,AddressFamily]" --output text
aws ec2 get-managed-prefix-list-entries --prefix-list-id pl-31a34658 --query "length(Entries)"
aws ec2 get-managed-prefix-list-entries --prefix-list-id pl-31a34658 --query "Entries[:5].Cidr" --output text
```

```
pl-31a34658	None	IPv4
52
13.124.199.0/24	130.176.0.0/18	130.176.128.0/21	130.176.136.0/23	130.176.140.0/22
```

Danh sách có 52 dải IPv4 và AWS tự cập nhật khi CloudFront thêm POP. Trong Security Group, một rule tham chiếu prefix list thay cho 52 rule riêng. Có một giới hạn cần biết: rule đó được **tính như khoảng 55 rule** trong quota 60 rule inbound mặc định của một Security Group, nên một SG chỉ chứa được một rule như vậy và vài rule khác.

Trong stack `infra/asg`, file `https.tf` đổi rule cổng 443 của SG của ALB từ `0.0.0.0/0` sang prefix list:

```hcl
# Bài 27: ALB chỉ nhận HTTPS từ các IP mà CloudFront dùng để gọi origin.
# Danh sách do AWS duy trì; nó tính như khoảng 55 rule trong quota của SG.
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
}
```

File `security.tf` bỏ rule cổng 80 từ Internet: người dùng giờ vào qua CloudFront (CloudFront tự chuyển HTTP sang HTTPS), và CloudFront gọi ALB bằng HTTPS. Apply stack `infra/asg` rồi thử lại:

```bash
terraform -chdir=infra/asg apply
curl -s -m 5 -w "HTTP %{http_code}\n" https://api.example.com/api/info
curl -s https://todo.example.com/api/info
```

```
aws_vpc_security_group_ingress_rule.alb_https: Destruction complete after 1s
aws_vpc_security_group_ingress_rule.alb_http: Destruction complete after 1s
aws_vpc_security_group_ingress_rule.alb_https: Creation complete after 0s [id=sgr-0623c332c53a29dc0]
Apply complete! Resources: 1 added, 0 changed, 2 destroyed.
HTTP 000
{"version": "v2", "host": "ip-10-0-11-187.ap-southeast-1.compute.internal", "attachments": false}
```

Gọi thẳng ALB nhận `HTTP 000`: Security Group bỏ qua gói tin nên curl không kết nối được và hết thời gian chờ sau 5 giây. Đi qua CloudFront vẫn chạy bình thường.

##### 6.2. Vì sao chưa đủ

Prefix list chứa IP của **toàn bộ** CloudFront, không chỉ distribution của bạn. Bất kỳ ai cũng có thể tạo một distribution trong tài khoản của họ, đặt origin là `api.example.com`, và request của họ đi từ đúng các IP trong danh sách. Lớp 1 chặn người gọi thẳng, nhưng không chặn người gọi qua một distribution khác.

##### 6.3. Lớp 2: header bí mật và listener rule

Lớp thứ hai dựa vào **custom header** của origin: distribution của ta gắn một header có giá trị bí mật vào mọi request gửi tới ALB, và ALB chỉ phục vụ request mang đúng header đó. Người khác không biết giá trị nên distribution của họ không gửi được.

Trong `cloudfront.tf`, origin `alb-api` thêm khối `custom_header`, với giá trị do Terraform sinh ngẫu nhiên:

```hcl
    # Header bí mật: ALB chỉ phục vụ request mang đúng header này (alb-guard.tf)
    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_verify.result
    }
```

File mới `alb-guard.tf` sinh giá trị và thêm hai listener rule vào listener HTTPS của ALB (cách viết listener rule giống Bài 17):

```hcl
# Bài 27: chỉ CloudFront của distribution này được gọi ALB.
# Lớp 1 (Security Group, stack infra/asg): chỉ nhận IP của CloudFront.
# Lớp 2 (ở đây): ALB chỉ forward request mang header bí mật mà distribution gắn vào.

resource "random_password" "origin_verify" {
  length  = 40
  special = false
}

data "aws_lb_listener" "https" {
  load_balancer_arn = data.aws_lb.api.arn
  port              = 443
}

data "aws_lb_target_group" "api" {
  name = "todo-asg-tf-tg"
}

# Có header đúng: forward tới máy app
resource "aws_lb_listener_rule" "from_cloudfront" {
  listener_arn = data.aws_lb_listener.https.arn
  priority     = 10

  condition {
    http_header {
      http_header_name = "X-Origin-Verify"
      values           = [random_password.origin_verify.result]
    }
  }

  action {
    type             = "forward"
    target_group_arn = data.aws_lb_target_group.api.arn
  }

  # Chỉ bật luật chặn sau khi distribution đã gửi header (Terraform chờ deploy xong)
  depends_on = [aws_cloudfront_distribution.web]
}

# Mọi request còn lại: 403
resource "aws_lb_listener_rule" "deny_others" {
  listener_arn = data.aws_lb_listener.https.arn
  priority     = 20

  condition {
    path_pattern {
      values = ["/*"]
    }
  }

  action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "Forbidden: please use https://${local.site_name}"
      status_code  = "403"
    }
  }

  depends_on = [aws_lb_listener_rule.from_cloudfront]
}
```

`random_password` cần thêm provider `hashicorp/random` vào `versions.tf` và chạy `terraform init -upgrade`. `depends_on` quyết định thứ tự: Terraform cập nhật distribution và chờ nó deploy xong, rồi mới tạo rule forward, rồi mới tạo rule chặn. Nếu rule chặn có hiệu lực trước khi distribution gửi header, người dùng thật sẽ nhận 403 trong vài phút.

Giá trị bí mật nằm trong Terraform state, nên state phải được bảo vệ như một secret (Bài 48 chuyển state lên S3 có mã hoá). Trong hệ thống thật, nên đổi giá trị định kỳ, và Bài 34 sẽ nói về cách lưu và xoay vòng secret bằng Secrets Manager.

Apply stack `infra/web`, rồi xem các rule của listener:

```bash
terraform -chdir=infra/web apply
aws elbv2 describe-rules --listener-arn <ARN listener 443> \
  --query "Rules[].{Priority:Priority,Condition:Conditions[0].Field,Action:Actions[0].Type}" --output table
```

```
random_password.origin_verify: Creation complete after 0s [id=none]
aws_cloudfront_distribution.web: Modifications complete after 33s [id=E13EELENHBNG79]
aws_lb_listener_rule.from_cloudfront: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-asg-tf-alb/...]
aws_lb_listener_rule.deny_others: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-asg-tf-alb/...]
Apply complete! Resources: 3 added, 1 changed, 0 destroyed.
------------------------------------------------
|                 DescribeRules                |
+----------------+----------------+------------+
|     Action     |   Condition    | Priority   |
+----------------+----------------+------------+
|  forward       |  http-header   |  10        |
|  fixed-response|  path-pattern  |  20        |
|  forward       |  None          |  default   |
+----------------+----------------+------------+
```

Rule 10 forward khi header khớp, rule 20 trả 403 cho mọi request còn lại, nên default action không bao giờ được dùng tới. Để thử riêng lớp 2, tôi tạm thêm một rule vào SG cho IP của máy tôi (lớp 1 cho tôi đi qua), gọi thẳng ALB, rồi xoá rule đó:

```bash
curl -s -w "\nHTTP %{http_code}\n" https://api.example.com/api/info
```

```
Forbidden: please use https://todo.example.com
HTTP 403
```

Request đến được ALB, nhưng không có header bí mật nên nhận 403 từ rule 20. Request qua CloudFront có header nên được forward. Hai lớp cùng nhau đảm bảo chỉ distribution của ta gọi được API.

#### 7. Signed URL cho nội dung riêng tư

Mọi thứ trong bucket đến giờ đều công khai qua CloudFront. Phần này tạo một vùng `/private/*` mà chỉ người có **signed URL** mới tải được, ví dụ file báo cáo hay bản PDF người dùng đã trả tiền mua.

##### 7.1. Signed URL, signed cookie và S3 presigned URL

Ba khái niệm này hay bị nhầm, và đề thi rất hay hỏi chúng:

| | CloudFront signed URL | CloudFront signed cookie | S3 presigned URL (Bài 23) |
|---|---|---|---|
| Ai ký | Server của bạn, bằng private key của một key pair bạn tự tạo | Như signed URL | Một IAM user hoặc role, bằng credentials của nó |
| Đi qua đâu | CloudFront (có cache, có POP gần người dùng) | CloudFront | Thẳng tới S3 |
| Phạm vi | Một URL | Nhiều file, ví dụ cả thư mục video HLS | Một object |
| Hợp với | Một file tải về | Nhiều file, hoặc khi không muốn đổi URL | Upload trực tiếp lên S3, hoặc tải khi không có CloudFront |

Chữ ký có hai dạng. **Canned policy** chỉ có thời điểm hết hạn, URL ngắn hơn. **Custom policy** thêm thời điểm bắt đầu, dải IP được phép, và có thể dùng ký tự đại diện cho đường dẫn. Bài này dùng canned policy.

CloudFront kiểm tra chữ ký bằng public key trong một **key group** được gắn vào behavior. Cách cũ là dùng **CloudFront key pair** của tài khoản root; AWS khuyên không dùng nữa vì nó bắt buộc đăng nhập root và không quản lý được bằng IAM.

##### 7.2. Tạo key pair

Key pair là một cặp khoá RSA 2048 bit, tạo bằng `openssl` trên máy của bạn. Private key chỉ nằm ở server tạo URL, không đưa lên AWS, không đưa vào Git; public key được tải lên CloudFront:

```bash
openssl genrsa -out private_key.pem 2048
openssl rsa -pubout -in private_key.pem -out public_key.pem
```

Tôi đặt `public_key.pem` vào `infra/web/keys/` để Terraform đọc, còn `private_key.pem` để ngoài thư mục của Terraform. Không nên để Terraform tự sinh private key (resource `tls_private_key`), vì khi đó private key sẽ nằm trong state.

##### 7.3. Key group và behavior /private/*

File mới `edge.tf` tạo public key, key group, và một file thử trong bucket:

```hcl
# ---------- Bài 27: signed URL cho /private/* ----------
# Public key: CloudFront dùng để kiểm chữ ký. Private key: chỉ server của bạn giữ,
# không bao giờ đưa lên AWS hay Terraform state (tạo bằng openssl, xem bài).
resource "aws_cloudfront_public_key" "signer" {
  name        = "todo-signer-2026-12"
  comment     = "Key ký signed URL cho /private/*"
  encoded_key = file("${path.module}/keys/public_key.pem")
}

resource "aws_cloudfront_key_group" "signers" {
  name    = "todo-signers"
  comment = "Các key được phép ký URL cho /private/*"
  items   = [aws_cloudfront_public_key.signer.id]
}

# Một file chỉ người có signed URL mới tải được
resource "aws_s3_object" "private_report" {
  bucket        = aws_s3_bucket.web.id
  key           = "private/report.txt"
  content       = "Báo cáo nội bộ: chỉ tải được bằng signed URL.\n"
  content_type  = "text/plain; charset=utf-8"
  cache_control = "private, max-age=60"
}
```

Key group có thể chứa nhiều public key (tối đa 5). Khi cần đổi key, ta thêm key mới vào nhóm, chuyển server sang ký bằng key mới, chờ các URL cũ hết hạn, rồi mới bỏ key cũ ra; nhờ vậy không URL nào hỏng giữa chừng.

Trong `cloudfront.tf`, thêm behavior thứ hai ngay sau `/api/*`. Tham số `trusted_key_groups` tương ứng với **Restrict viewer access: Yes** trên console:

```hcl
  # /private/* tới bucket, nhưng chỉ khi URL có chữ ký hợp lệ của một key trong key group
  ordered_cache_behavior {
    path_pattern           = "/private/*"
    target_origin_id       = "s3-web"
    viewer_protocol_policy = "https-only"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id
    trusted_key_groups     = [aws_cloudfront_key_group.signers.id]
  }
```

Có thể dùng `CachingOptimized` ở đây, vì chữ ký nằm trong query string và không thuộc cache key: CloudFront kiểm tra chữ ký trước, rồi mới tra cache theo đường dẫn. Hai người có hai signed URL khác nhau cho cùng một file vẫn dùng chung một bản sao trong cache.

##### 7.4. Thử signed URL

Sau `apply`, ghi lại ID của public key (`K2QBOAZ38P5FBB` trong lab, xem bằng `terraform state show aws_cloudfront_public_key.signer`). Đầu tiên, gọi file không có chữ ký:

```bash
curl -s -i https://todo.example.com/private/report.txt
```

```
HTTP/2 403 
server: CloudFront
content-type: text/xml
x-cache: Error from cloudfront

<?xml version="1.0" encoding="UTF-8"?><Error><Code>MissingKey</Code><Message>Missing Key-Pair-Id query parameter or cookie value</Message></Error>
```

CloudFront từ chối ngay tại POP, không gọi tới bucket. Lỗi này hiện ra đúng là nhờ đã sửa custom error response ở mục 5.2; trước đó nó sẽ bị đổi thành trang 404. Tạo một signed URL hết hạn sau 5 phút bằng lệnh `aws cloudfront sign` (trong ứng dụng thật, server dùng thư viện như `botocore.signers.CloudFrontSigner` để làm việc tương tự):

```bash
EXP=$(date -v+5M +%s)   # hết hạn sau 5 phút (Linux: date -d '+5 min' +%s)
URL=$(aws cloudfront sign --url https://todo.example.com/private/report.txt \
  --key-pair-id K2QBOAZ38P5FBB --private-key file://private_key.pem --date-less-than $EXP)
echo $URL
curl -s -w "HTTP %{http_code}\n" "$URL"
```

```
https://todo.example.com/private/report.txt?Expires=1797139103&Signature=W3xkV...(cắt bớt)&Key-Pair-Id=K2QBOAZ38P5FBB
Báo cáo nội bộ: chỉ tải được bằng signed URL.
HTTP 200
```

URL có ba tham số: `Expires` (thời điểm hết hạn, tính bằng giây Unix), `Signature` (chữ ký) và `Key-Pair-Id` (ID của public key để kiểm tra). Có chữ ký hợp lệ thì tải được. Thử ba cách dùng sai: dùng chữ ký của `report.txt` cho một file khác, sửa một ký tự trong chữ ký, và dùng một URL đã hết hạn (ký với thời hạn 5 giây rồi chờ 10 giây):

```bash
curl -s -w "\nHTTP %{http_code}\n" "${URL/report.txt/other.txt}"
curl -s -w "\nHTTP %{http_code}\n" "${URL/Signature=/Signature=A}"
URL=$(aws cloudfront sign ... --date-less-than $(date -v+5S +%s))
curl -s -w "\nHTTP %{http_code}\n" "$URL"; sleep 10; curl -s -w "\nHTTP %{http_code}\n" "$URL"
```

```
<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>
HTTP 403
<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>
HTTP 403
Báo cáo nội bộ: chỉ tải được bằng signed URL.

HTTP 200
<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>
HTTP 403
```

Chữ ký gắn với đúng đường dẫn và thời hạn, nên không dùng lại được cho file khác, không sửa được, và hết hạn đúng lúc. CloudFront không nói rõ lý do cụ thể (chỉ `AccessDenied`) để người dò không biết mình sai ở đâu.

#### 8. CloudFront Functions

Tính năng cuối của bài là chạy một đoạn code ngắn ngay tại POP. Ví dụ đơn giản và thực tế là **đường dẫn đẹp**: người dùng gõ `/about` thay vì `/about.html`.

##### 8.1. Vấn đề

Bucket có file `about.html`, nhưng không có key `about`:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://todo.example.com/about.html
curl -s -o /dev/null -w "%{http_code}\n" https://todo.example.com/about
```

```
200
404
```

`default_root_object` của Bài 26 chỉ áp dụng cho đúng đường dẫn `/`, không cho `/about` hay `/docs/`. Cần đổi đường dẫn **trước** khi CloudFront tra cache và gọi bucket.

##### 8.2. CloudFront Functions và Lambda@Edge

CloudFront có hai nơi chạy code, và đề thi hay hỏi chọn cái nào:

| | CloudFront Functions | Lambda@Edge |
|---|---|---|
| Chạy ở đâu | Mọi POP (hơn 600 nơi) | Regional edge cache (khoảng 13 nơi) |
| Ngôn ngữ | JavaScript (bản rút gọn, runtime `cloudfront-js-2.0`) | Node.js, Python |
| Sự kiện | Viewer request, viewer response | Cả bốn: viewer request/response, origin request/response |
| Thời gian chạy tối đa | Dưới 1 ms | 5 giây (viewer), 30 giây (origin) |
| Mạng, file, body của request | Không | Có |
| Giá | Khoảng 1/6 giá Lambda@Edge | Theo request và thời gian chạy |
| Hợp với | Đổi URL, chuyển hướng, thêm/sửa header, kiểm tra token đơn giản, A/B test theo cookie | Gọi dịch vụ khác, đổi ảnh, xác thực phức tạp, đọc body |

Đổi đường dẫn là việc nhỏ, chỉ đọc và sửa URL, nên CloudFront Functions là đủ.

##### 8.3. Viết và gắn hàm

File `functions/pretty-urls.js` nhận sự kiện `viewer request`, sửa `request.uri`, rồi trả request đã sửa cho CloudFront đi tiếp:

```javascript
// CloudFront Function (viewer request): đường dẫn "đẹp" không có đuôi file.
//   /about      -> /about.html
//   /docs/      -> /docs/index.html
// Đường dẫn có đuôi (.css, .js, .png...) và /api/* giữ nguyên.
function handler(event) {
  var request = event.request;
  var uri = request.uri;

  if (uri.endsWith("/")) {
    request.uri = uri + "index.html";
  } else if (!uri.split("/").pop().includes(".")) {
    request.uri = uri + ".html";
  }
  return request;
}
```

Hàm chỉ thay đổi đường dẫn mà CloudFront dùng bên trong; người dùng vẫn thấy `/about` trên thanh địa chỉ, khác với chuyển hướng. Trong `edge.tf`, tạo hàm, và trong `cloudfront.tf`, gắn nó vào **default behavior**. Hàm không gắn vào `/api/*`, nên request tới API không bị đổi:

```hcl
# ---------- Bài 27: CloudFront Function cho đường dẫn đẹp ----------
resource "aws_cloudfront_function" "pretty_urls" {
  name    = "todo-pretty-urls"
  runtime = "cloudfront-js-2.0"
  comment = "/about -> /about.html, /docs/ -> /docs/index.html"
  code    = file("${path.module}/functions/pretty-urls.js")
  publish = true # false: chỉ lưu bản DEVELOPMENT để thử, chưa dùng được trong behavior
}
```

```hcl
  default_cache_behavior {
    # ... như Bài 26

    # Chạy ở POP, trước khi CloudFront tra cache
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.pretty_urls.arn
    }
  }
```

Một hàm có hai giai đoạn: **DEVELOPMENT** để sửa và thử, **LIVE** là bản đã publish mà behavior dùng. `publish = true` để Terraform publish mỗi khi code đổi.

##### 8.4. Thử hàm

Trước khi đưa hàm ra mọi POP, có thể chạy thử nó với một sự kiện giả lập bằng `test-function`. File `event-about.json` mô tả một request `GET /about`:

```json
{
  "version": "1.0",
  "context": { "eventType": "viewer-request" },
  "viewer": { "ip": "198.51.100.10" },
  "request": { "method": "GET", "uri": "/about", "headers": {}, "cookies": {}, "querystring": {} }
}
```

```bash
ETAG=$(aws cloudfront describe-function --name todo-pretty-urls --stage LIVE --query ETag --output text)
aws cloudfront test-function --name todo-pretty-urls --stage LIVE --if-match $ETAG \
  --event-object fileb://event-about.json \
  --query "TestResult.{Utilization:ComputeUtilization,Output:FunctionOutput,Error:FunctionErrorMessage}"
```

```
{
    "Utilization": "6",
    "Output": "{\"request\":{\"method\":\"GET\",\"uri\":\"/about.html\",\"querystring\":{},\"headers\":{},\"cookies\":{}}}",
    "Error": ""
}
```

`uri` đã đổi thành `/about.html`. `ComputeUtilization` là phần trăm thời gian chạy tối đa mà hàm đã dùng; 6 nghĩa là còn rất xa giới hạn. Nếu con số này gần 100, CloudFront có thể từ chối chạy hàm. Thử thật qua distribution:

```bash
for p in /about /about.html / /assets/style.css /khong-co; do
  printf '%-20s ' $p; curl -s -o /dev/null -w "%{http_code}\n" https://todo.example.com$p
done
```

```
/about               200
/about.html          200
/                    200
/assets/style.css    200
/khong-co            404
```

`/about` giờ trả 200. Đường dẫn có đuôi file giữ nguyên. `/khong-co` được đổi thành `/khong-co.html`, không có trong bucket, nên S3 trả 404 và custom error response hiện trang 404 như mong đợi.

#### 9. Kiểm tra

Như các bài trước, kiểm tra theo ba mức: đọc lại cấu hình, hỏi AWS, và thử thật.

##### 9.1. Đọc lại cấu hình

Cả hai stack không còn khác biệt nào giữa code và thực tế:

```bash
terraform -chdir=infra/web plan -detailed-exitcode >/dev/null; echo "web plan exit=$?"
terraform -chdir=infra/asg plan -detailed-exitcode >/dev/null; echo "asg plan exit=$?"
```

```
web plan exit=0
asg plan exit=0
```

##### 9.2. Hỏi AWS

Danh sách behavior trên console (tab **Behaviors** của distribution) cho thấy đủ ba behavior theo đúng thứ tự:

![Behaviors (3): 0 /api/* tới alb-api, Managed-CachingDisabled, Managed-AllViewerExceptHostHeader; 1 /private/* tới s3-web, HTTPS only; 2 Default (*) tới s3-web]({{ site.baseurl }}/assets/images/post_250/console-07-behaviors-list.jpg)

Đọc lại behavior `/api/*` bằng CLI:

```bash
aws cloudfront get-distribution-config --id $D --query "DistributionConfig.CacheBehaviors.Items[0].{PathPattern:PathPattern,TargetOriginId:TargetOriginId,ViewerProtocolPolicy:ViewerProtocolPolicy,AllowedMethods:AllowedMethods.Items,CachedMethods:AllowedMethods.CachedMethods.Items,CachePolicyId:CachePolicyId,OriginRequestPolicyId:OriginRequestPolicyId,Compress:Compress}"
```

```
{
    "PathPattern": "/api/*",
    "TargetOriginId": "alb-api",
    "ViewerProtocolPolicy": "redirect-to-https",
    "AllowedMethods": [
        "HEAD",
        "DELETE",
        "POST",
        "GET",
        "OPTIONS",
        "PUT",
        "PATCH"
    ],
    "CachedMethods": [
        "HEAD",
        "GET"
    ],
    "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
    "OriginRequestPolicyId": "b689b0a8-53d0-40ab-baf2-68738e2966ac",
    "Compress": true
}
```

Hai ID khớp với `CachingDisabled` và `AllViewerExceptHostHeader` trong danh sách ở mục 4.

##### 9.3. Thử thật

Script `check-27.sh` gom mọi lần thử của bài vào một chỗ:

```bash
#!/bin/bash
# Kiểm tra Bài 27. Dùng: bash check-27.sh todo.example.com api.example.com
SITE=https://$1; API=https://$2
code() { curl -s -o /dev/null -m 5 -w "%{http_code}" "$@"; }
echo "1. Trang chủ:                 $(code $SITE/)"
echo "2. GET /api/todos qua CF:     $(code $SITE/api/todos)"
echo "3. POST /api/todos qua CF:    $(code -X POST $SITE/api/todos -H 'Content-Type: application/json' -d '{"title":"check"}')"
echo "4. /api/info không bị cache:  $(curl -s -D - -o /dev/null $SITE/api/info | grep -i '^x-cache' | tr -d '\r')"
echo "5. Gọi thẳng ALB:             $(code $API/api/info) (000 = bị Security Group chặn)"
echo "6. /about (CloudFront Func):  $(code $SITE/about)"
echo "7. Trang không tồn tại:       $(code $SITE/khong-co)"
echo "8. /private/ không chữ ký:    $(code $SITE/private/report.txt)"
```

```
1. Trang chủ:                 200
2. GET /api/todos qua CF:     200
3. POST /api/todos qua CF:    201
4. /api/info không bị cache:  x-cache: Miss from cloudfront
5. Gọi thẳng ALB:             000 (000 = bị Security Group chặn)
6. /about (CloudFront Func):  200
7. Trang không tồn tại:       404
8. /private/ không chữ ký:    403
9. /private/ có chữ ký:       200
```

Dòng 9 là signed URL tạo như mục 7.4. Mọi kết quả đều đúng như mong đợi.

#### Dọn tài nguyên

Bài 28 dùng tiếp cả hai stack: API sẽ chuyển dữ liệu sang RDS, và frontend vẫn gọi nó qua CloudFront. Nếu bạn làm tiếp ngay, **giữ nguyên** mọi thứ. Nếu dừng ở đây, ALB và hai máy EC2 tốn khoảng 1,2 USD mỗi ngày, nên hãy xoá, theo thứ tự stack `infra/web` trước rồi mới tới `infra/asg`:

```bash
terraform -chdir=infra/web destroy
terraform -chdir=infra/asg destroy
```

Thứ tự quan trọng vì `infra/web` đọc ALB (data source) và thêm listener rule vào nó. Xoá `infra/asg` trước sẽ xoá ALB cùng các listener rule mà `infra/web` đang quản lý, và lần `destroy` sau của `infra/web` sẽ lỗi vì không đọc được ALB.

Origin, behavior và các thay đổi làm trên console đều đã nằm trong Terraform, nên không có gì phải dọn bằng tay. Rule tạm cho IP của tôi ở mục 6.3 đã được xoá ngay sau khi thử. File `private_key.pem` giữ lại nếu muốn tạo signed URL ở bài sau; nếu không, xoá nó, và tuyệt đối không commit nó vào Git.

#### Tóm tắt

- Một distribution có thể có nhiều **origin** và nhiều **cache behavior**. Request đi theo behavior đầu tiên có path pattern khớp; không khớp thì đi theo default behavior. Đường dẫn được giữ nguyên khi tới origin.
- Đặt frontend và API dưới cùng một tên miền (`/api/*` tới ALB) giúp bỏ hẳn CORS.
- **Cache policy** quyết định cache key và TTL; **origin request policy** quyết định những gì được chuyển thêm tới origin. Cho API: `CachingDisabled` cộng `AllViewerExceptHostHeader`, và cho phép đủ 7 method.
- API bị cache nhận ra qua `x-cache: Hit` hoặc header `age` trên câu trả lời của API.
- **Custom error response** áp dụng cho cả distribution, kể cả API. Bắt 403 sẽ che lỗi thật; cho CloudFront `s3:ListBucket` để S3 trả 404, rồi chỉ bắt 404.
- Custom origin dùng HTTPS cần tên origin khớp với chứng chỉ của origin. Không dùng tên `elb.amazonaws.com` khi chứng chỉ cấp cho tên miền riêng.
- Chỉ cho CloudFront gọi ALB bằng hai lớp: Security Group dùng managed prefix list `com.amazonaws.global.cloudfront.origin-facing`, và **custom header** bí mật được listener rule của ALB kiểm tra.
- **Signed URL** (một file) và **signed cookie** (nhiều file) dùng key pair của bạn, kiểm tra bằng **key group**. Khác với S3 presigned URL, chúng đi qua CloudFront.
- **CloudFront Functions** chạy ở mọi POP, dưới 1 ms, cho việc nhẹ như đổi URL hay header. **Lambda@Edge** cho việc nặng hơn, cần mạng hoặc body.
- Thay đổi làm tay trên console hay CLI lộ ra ở `terraform plan` tiếp theo, và `apply` đưa thực tế về đúng code.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Frontend và API cùng tên miền, tránh CORS" | Một distribution, **cache behavior** `/api/*` tới ALB hoặc API Gateway |
| "Dữ liệu cá nhân của người dùng này hiện cho người dùng khác" | API bị cache: dùng **CachingDisabled**, hoặc đưa header/cookie định danh vào cache key |
| "Origin chỉ được nhận request từ CloudFront" (ALB/EC2) | SG với **managed prefix list** của CloudFront, cộng **custom header** kiểm tra ở ALB (hoặc WAF) |
| "Origin chỉ được nhận request từ CloudFront" (S3) | **OAC** (Bài 26) |
| "Chỉ khách hàng đã trả tiền được tải một file" | **CloudFront signed URL** |
| "Chỉ thành viên được xem nhiều file video, không đổi URL" | **CloudFront signed cookie** |
| "Người dùng upload thẳng lên S3 không qua server" | **S3 presigned URL** |
| "Chạy code nhẹ ở edge: đổi URL, chuyển hướng, thêm header, độ trễ thấp nhất, rẻ nhất" | **CloudFront Functions** |
| "Chạy code ở edge cần gọi mạng, đọc body, hoặc chạy ở origin request/response" | **Lambda@Edge** |
| "CloudFront trả 502 khi gọi origin HTTPS" | Chứng chỉ của origin không khớp tên origin, hết hạn, hoặc không đủ chuỗi chứng chỉ |
| "Giảm tải cho origin khi nhiều POP cùng lấy một nội dung" | **Origin Shield** |
| "Origin chính hỏng, tự chuyển sang origin dự phòng" | **Origin group** (origin failover) |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng có frontend trên S3 và API sau ALB, cùng phục vụ qua một CloudFront distribution với behavior `/api/*`. Sau khi người dùng thêm một mục mới, danh sách vẫn hiện bản cũ trong nhiều giờ. API trả về đúng khi gọi thẳng ALB. Nguyên nhân có khả năng nhất là gì?

- A. ALB đang bật sticky session.
- B. Behavior `/api/*` dùng cache policy `CachingOptimized`.
- C. Origin request policy không chuyển header `Host`.
- D. Distribution chưa bật HTTP/3.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Câu trả lời của `GET` được cache với TTL mặc định một ngày, nên sau `POST`, CloudFront vẫn trả bản cũ (mục 4.1). Dấu hiệu là `x-cache: Hit from cloudfront` trên câu trả lời của API. A khiến người dùng dính một máy nhưng không làm dữ liệu cũ hàng giờ. C và D không liên quan tới cache.
</details>

**Câu 2.** Một công ty đặt CloudFront trước một ALB công khai và muốn đảm bảo không ai gọi thẳng ALB được, kể cả qua một CloudFront distribution của người khác. Cách nào đáp ứng đầy đủ yêu cầu?

- A. Security Group của ALB chỉ cho phép managed prefix list `com.amazonaws.global.cloudfront.origin-facing`.
- B. Cấu hình CloudFront gửi một custom header có giá trị bí mật, ALB chỉ forward request có header đó; kết hợp Security Group dùng prefix list của CloudFront.
- C. Dùng OAC cho origin ALB.
- D. Đặt ALB trong private subnet.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Prefix list chặn người gọi thẳng, nhưng chứa IP của toàn bộ CloudFront nên không chặn distribution của người khác; header bí mật chặn trường hợp đó (mục 6). A thiếu lớp thứ hai. C: OAC dành cho S3 (và Lambda function URL, MediaStore), không dùng cho ALB. D làm ALB công khai không còn nhận được request từ CloudFront; với ALB nội bộ cần dùng tính năng VPC origin, là một cấu hình khác.
</details>

**Câu 3.** Một nền tảng học trực tuyến lưu video bài giảng dạng HLS (một file danh sách và hàng trăm đoạn video nhỏ) trong S3, phục vụ qua CloudFront. Chỉ học viên đã đăng ký được xem, và trình phát video không cho sửa URL của từng đoạn. Nên dùng gì?

- A. S3 presigned URL cho từng đoạn video.
- B. CloudFront signed URL cho từng đoạn video.
- C. CloudFront signed cookie.
- D. Bucket policy giới hạn theo IP của học viên.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Signed cookie cho phép truy cập nhiều file mà không phải đổi URL; trình duyệt tự gửi cookie với mọi request tới distribution. B phải ký từng URL, và trình phát không sửa được URL của các đoạn. A bỏ qua CloudFront. D không khả thi vì IP của học viên thay đổi.
</details>

**Câu 4.** Một trang web muốn chuyển hướng người dùng tới phiên bản ngôn ngữ phù hợp dựa trên header `Accept-Language`, với độ trễ thấp nhất và chi phí thấp nhất, cho hàng triệu request mỗi ngày. Nên dùng gì?

- A. Lambda@Edge ở sự kiện origin request.
- B. CloudFront Functions ở sự kiện viewer request.
- C. Một listener rule trên ALB.
- D. Lambda function sau API Gateway.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đọc một header và trả chuyển hướng là việc nhẹ, không cần mạng hay body; CloudFront Functions chạy ở mọi POP, dưới 1 ms, và rẻ hơn khoảng 6 lần so với Lambda@Edge (mục 8.2). A chạy được nhưng chậm và đắt hơn, và origin request chỉ chạy khi cache Miss. C và D bắt request đi tới region, xa người dùng hơn.
</details>

**Câu 5.** Một distribution phục vụ cả frontend (S3) và API (ALB). Distribution có custom error response đổi mã 403 thành `/error.html` với mã 200. Đội API báo rằng client mobile nhận một trang HTML với mã 200 khi token hết hạn, thay vì mã 403 để client đăng nhập lại. Cách sửa tốt nhất là gì?

- A. Đổi API trả 401 thay vì 403 khi token hết hạn, và bỏ custom error response cho 403 bằng cách cho CloudFront quyền `s3:ListBucket` để S3 trả 404 cho file không có.
- B. Tắt cache cho behavior của API.
- C. Đổi origin request policy sang `AllViewer`.
- D. Thêm `Cache-Control: no-store` vào câu trả lời của API.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Custom error response áp dụng cho cả distribution, nên lỗi 403 của API cũng bị đổi thành trang HTML (mục 4.2). Bỏ quy tắc bắt 403 (S3 trả 404 nhờ `s3:ListBucket`) để lỗi của API đi thẳng tới client; 401 cũng là mã đúng hơn cho token hết hạn. B, C và D không ảnh hưởng tới custom error response.
</details>

Frontend và API giờ chung một tên miền, nhưng todo vẫn nằm rải rác trên đĩa của từng máy, như mục 3.3 đã thấy. Bài 28 sẽ chuyển dữ liệu sang **Amazon RDS for PostgreSQL**: một database được AWS quản lý, mà mọi máy sau ALB cùng dùng chung.
