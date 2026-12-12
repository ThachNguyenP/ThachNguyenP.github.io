---
layout: post
title:  "245. AWS cho backend developer (Bài 22: ACM: chứng chỉ TLS miễn phí, xác minh qua DNS, HTTPS cho ALB, chuyển HTTP sang HTTPS)."
date:   2026-11-30 11:30:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ACM, HTTPS, TLS, ALB, Route 53, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 22
---
Sau Bài 20, gõ `http://api.example.com` là gọi được todo API. Nhưng chữ đầu tiên trong địa chỉ đó là **HTTP**, nghĩa là mọi dữ liệu đi trên mạng ở dạng chữ thường, không được mã hoá. Bất kỳ ai nằm giữa người dùng và ALB (Wi-Fi quán cà phê, một router bị chiếm quyền) đều đọc được nội dung request, kể cả token đăng nhập, và còn sửa được nội dung trả về. Trình duyệt cũng biết điều này nên đánh dấu trang là "Not secure". Ngoài ra, nhiều tính năng web hiện đại như cookie có cờ `Secure`, HTTP/2 hay service worker chỉ hoạt động trên HTTPS.

Để chuyển sang HTTPS, máy chủ cần một **chứng chỉ TLS** chứng minh nó đúng là `api.example.com`. Trước đây, việc này thường gồm mua chứng chỉ, chép file lên máy chủ, và nhớ gia hạn mỗi năm (quên là trang báo lỗi). Trên AWS, **ACM** (AWS Certificate Manager) lo gần hết: nó cấp chứng chỉ **miễn phí**, **tự gia hạn**, và gắn thẳng vào ALB mà bạn không phải đụng tới file nào. Bài này xin một chứng chỉ, chứng minh bạn sở hữu tên miền bằng một bản ghi DNS trong hosted zone của Bài 20, gắn chứng chỉ vào ALB, rồi cấu hình để mọi request HTTP tự chuyển sang HTTPS.

> **Trong bài này**
> - **Bạn sẽ làm được:** xin chứng chỉ ACM dùng cho hai tên miền và xác minh quyền sở hữu qua DNS chỉ bằng một nút bấm; thêm listener HTTPS:443 vào ALB; đổi listener HTTP:80 thành chuyển hướng 301 sang HTTPS; kiểm tra chứng chỉ bằng `curl` và `openssl`; tìm hiểu những lỗi hay gặp; và làm lại toàn bộ bằng Terraform.
> - **Thời gian:** khoảng 45 phút.
> - **Chi phí:** chứng chỉ ACM public **miễn phí**. ALB và 2 máy tốn khoảng **0,057 USD/giờ** như Bài 18.
> - **Cần có:** hosted zone và tên miền đã trỏ về Route 53 (Bài 20), stack `infra/asg` (Bài 18–19), và bản ghi `api` Alias tới ALB (Bài 20).
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật dữ liệu khi truyền) và D2. Đề hay hỏi chứng chỉ cho CloudFront phải xin ở region nào, nên xác minh bằng DNS hay email, chứng chỉ import có tự gia hạn không, làm sao để nhiều tên miền dùng chung một ALB (SNI), và chuyển hướng HTTP sang HTTPS ở đâu.

> **Thuật ngữ trong bài**
> - **TLS**: giao thức mã hoá nằm bên dưới HTTPS (tên cũ là SSL). Có thể hiểu HTTPS đơn giản là HTTP chạy bên trong một kết nối TLS.
> - **Chứng chỉ** (certificate): một "giấy tờ" điện tử chứng minh máy chủ đúng là `api.example.com`. Nó được ký bởi một **CA** (certificate authority, tổ chức cấp chứng chỉ) mà trình duyệt tin tưởng. Đi kèm chứng chỉ là một **private key** mà chỉ máy chủ được giữ; ai có private key thì giả mạo được máy chủ.
> - **SAN** (Subject Alternative Name): danh sách các tên mà một chứng chỉ dùng được, ví dụ cả `api.example.com` lẫn `www.example.com`.
> - **TLS termination**: ALB giải mã TLS ngay tại nó, rồi gửi HTTP thường tới các máy phía sau qua mạng nội bộ của VPC.
> - **SNI** (Server Name Indication): ngay lúc bắt đầu kết nối TLS, client gửi kèm tên miền mà nó muốn vào. Nhờ đó, một ALB giữ nhiều chứng chỉ biết phải đưa ra chứng chỉ nào.

#### 1. HTTPS trên ALB chạy thế nào

Trước khi làm, hãy hình dung đường đi của một request sau khi bài này xong. Điểm mấu chốt là việc mã hoá diễn ra ở **ALB**, không ở máy chạy API:

```
Trình duyệt ──HTTPS:443──▶ ALB (giữ chứng chỉ, giải mã) ──HTTP:8000──▶ máy chạy API
           ──HTTP:80───▶ ALB: "301, đi sang https://..."
```

Sơ đồ này có ba điều đáng chú ý:

- Chứng chỉ và private key nằm ở **ACM**. ALB lấy chúng từ ACM khi cần; bạn không bao giờ nhìn thấy private key và không phải chép file nào lên máy. Điều này an toàn hơn nhiều so với cách truyền thống, nơi private key nằm trên ổ đĩa của máy chủ và có thể bị lộ.
- Máy chạy API **không phải thay đổi gì**: nó vẫn nghe HTTP ở cổng 8000 và vẫn nằm trong subnet private. Đoạn đường từ ALB tới máy là mạng nội bộ của VPC, người ngoài không đi vào được.
- Cổng 80 vẫn mở, nhưng không phục vụ nội dung nữa, mà chỉ trả lời "hãy sang HTTPS". Nhờ vậy, người dùng gõ `api.example.com` mà không có `https://` phía trước vẫn được dẫn tới đúng chỗ.

ACM có ba cách để có chứng chỉ. Bài này dùng cách thứ nhất, phổ biến nhất; hai cách còn lại hay xuất hiện trong đề thi nên bạn cần biết chúng khác nhau thế nào:

| | ACM public (bài này) | Chứng chỉ import vào ACM | ACM Private CA |
|---|---|---|---|
| Ai cấp | Amazon (trình duyệt tin) | Một CA bên ngoài mà bạn mua | CA riêng của bạn |
| Giá | Miễn phí | Tiền mua chứng chỉ ở CA ngoài | Trả theo tháng cho CA và cho mỗi chứng chỉ |
| Tự gia hạn | Có | **Không**, bạn phải import lại trước khi hết hạn | Có |
| Dùng cho | Website, API công khai | Khi buộc phải dùng chứng chỉ của một CA cụ thể | Dịch vụ nội bộ, xác thực hai chiều (mTLS) |

#### 2. Chuẩn bị

Bài này cần ALB đang chạy và bản ghi `api` trỏ tới nó. Apply lại stack `infra/asg` (nếu bạn đã xoá ở bài trước), lấy zone ID, rồi gọi thử qua HTTP để chắc mọi thứ vẫn chạy:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1 DOMAIN=example.com
terraform -chdir=infra/asg apply   # ALB + ASG của Bài 18–19
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name $DOMAIN --query "HostedZones[0].Id" --output text | cut -d/ -f3)
curl -s http://api.$DOMAIN/health; echo
```

```
{"status": "ok"}
```

Nếu lệnh `curl` không trả về gì, có thể bạn đã xoá bản ghi `api` của Bài 20. Khi đó tạo lại bản ghi Alias tới ALB như mục 5 của Bài 20.

Còn một điều cần nhớ trước khi xin chứng chỉ: chứng chỉ ACM là tài nguyên **theo region**, và chỉ dùng được cho dịch vụ trong cùng region. ALB của ta ở Singapore, nên chứng chỉ phải được xin ở `ap-southeast-1`. Có một ngoại lệ quan trọng là CloudFront, sẽ nói ở phần Góc ôn thi.

#### 3. Xin chứng chỉ trên console

Việc đầu tiên là xin chứng chỉ. ACM sẽ không cấp ngay, mà yêu cầu bạn chứng minh mình thực sự điều khiển tên miền. Nếu không có bước này, ai cũng có thể xin chứng chỉ cho `google.com`.

##### 3.1. Form Request certificate

Mở **Certificate Manager** (kiểm tra góc trên đang là region Singapore), bấm **Request a certificate**, chọn **Request a public certificate**, rồi bấm **Next**.

Ở ô **Fully qualified domain name**, nhập `api.example.com`. Ta cũng muốn chứng chỉ dùng được cho `www.example.com`, nên bấm **Add another name to this certificate** rồi nhập thêm tên đó:

![Form Request public certificate: hai tên api.example.com và www.example.com; Allow export: Disable export]({{ site.baseurl }}/assets/images/post_245/console-01-request-names.jpg)

![Validation method: DNS validation, Email validation (deprecated); Key algorithm: RSA 2048, ECDSA P 256, ECDSA P 384]({{ site.baseurl }}/assets/images/post_245/console-02-validation-key.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Fully qualified domain name** | Các tên mà chứng chỉ dùng được. Tên đầu tiên là tên chính, và tất cả các tên đều nằm trong SAN | `api.example.com`, `www.example.com` | Khi có nhiều subdomain, dùng wildcard `*.example.com`. Lưu ý wildcard chỉ phủ **đúng một** cấp: nó không phủ `example.com`, cũng không phủ `a.b.example.com` |
| **Allow export** | Cho phép tải chứng chỉ cùng private key về để dùng trên máy chủ tự quản | Disable export | Khi cần TLS ở chỗ mà ACM không gắn trực tiếp được, ví dụ một máy chủ bạn tự cài. Theo console, xuất chứng chỉ không tính thêm tiền, nhưng gọi API export vượt hạn mức hằng tháng thì bị tính |
| **Validation method** | Cách bạn chứng minh mình sở hữu tên miền | DNS validation | Chỉ chọn email khi bạn không sửa được DNS; console đã ghi email là **deprecated** (sắp bị bỏ) |
| **Key algorithm** | Loại khoá mã hoá | RSA 2048 | ECDSA có khoá ngắn hơn và bắt tay nhanh hơn, nhưng vài client rất cũ không hỗ trợ |
| **Tags** | Nhãn | `Project = aws-lab` | |

Bấm **Request**.

##### 3.2. Xác minh bằng DNS

Chứng chỉ vừa tạo chưa dùng được, nó đang ở trạng thái **Pending validation** (chờ xác minh):

![Certificate status: Pending validation, In use: No, Renewal eligibility: Ineligible, Type: Amazon Issued]({{ site.baseurl }}/assets/images/post_245/console-03-pending.jpg)

Cách xác minh bằng DNS hoạt động như sau. Với mỗi tên trong chứng chỉ, ACM đưa ra một bản ghi **CNAME** có tên và giá trị ngẫu nhiên, và yêu cầu bạn tạo bản ghi đó trong DNS của tên miền. Chỉ người điều khiển DNS của tên miền mới tạo được bản ghi này. Khi ACM tra DNS và thấy đúng bản ghi nó yêu cầu, ACM coi như bạn đã chứng minh quyền sở hữu và cấp chứng chỉ.

Xem các bản ghi CNAME mà ACM yêu cầu bằng CLI:

```bash
CERT=$(aws acm list-certificates --query "CertificateSummaryList[?DomainName=='api.$DOMAIN'].CertificateArn | [0]" --output text)
aws acm describe-certificate --certificate-arn $CERT \
  --query "Certificate.DomainValidationOptions[].[DomainName,ValidationStatus,ResourceRecord.Name,ResourceRecord.Type,ResourceRecord.Value]" \
  --output text
```

```
api.example.com	PENDING_VALIDATION	_fbf7e4bd11beb297ab94c56048c11ea2.api.example.com.	CNAME	_f4b7f01efb859a1a36d8410f2d0f2992.wzccmgtwzk.acm-validations.aws.
www.example.com	PENDING_VALIDATION	_d01171fe88fc459f64ad84c70713ed5c.www.example.com.	CNAME	_beec242d7711b5ae75bc52ac0508d5be.wzccmgtwzk.acm-validations.aws.
```

Mỗi tên có một bản ghi riêng. Nếu DNS của bạn ở nhà cung cấp khác, bạn sẽ phải chép từng tên và giá trị này sang đó. Nhưng zone của ta nằm ngay trên Route 53, nên ACM làm hộ được. Trong trang chứng chỉ, ở mục **Domain validation**, bấm **Create records in Route 53**:

![Domain validation (2): hai tên đang Pending validation; nút Create records in Route 53]({{ site.baseurl }}/assets/images/post_245/console-04-domain-validation.jpg)

Console liệt kê các bản ghi sắp tạo. Cột **Is domain in Route 53?** là **Yes** cho cả hai tên, nghĩa là ACM tìm thấy hosted zone phù hợp:

![Create DNS records in Amazon Route 53: chọn cả hai tên, cột Is domain in Route 53? là Yes]({{ site.baseurl }}/assets/images/post_245/console-05-create-records.jpg)

Bấm **Create records**. Để biết việc xác minh mất bao lâu, tôi chạy một vòng lặp hỏi trạng thái chứng chỉ mỗi 10 giây:

```bash
while :; do
  echo "$(date +%T) $(aws acm describe-certificate --certificate-arn $CERT \
    --query "Certificate.[Status,join(',',DomainValidationOptions[].ValidationStatus)]" --output text)"
  sleep 10
done
```

```
13:30:41 bấm Request
13:31:21 PENDING_VALIDATION	PENDING_VALIDATION,PENDING_VALIDATION   (vừa tạo 2 CNAME)
13:31:32 PENDING_VALIDATION	SUCCESS,PENDING_VALIDATION
13:31:42 PENDING_VALIDATION	SUCCESS,SUCCESS
13:31:53 ISSUED	SUCCESS,SUCCESS
```

Cột đầu là trạng thái chung của chứng chỉ, cột sau là trạng thái xác minh của từng tên. Hai tên lần lượt được xác minh, và chỉ **32 giây** sau khi tạo CNAME, chứng chỉ đã chuyển sang **Issued** (đã cấp):

![Certificate status: Issued]({{ site.baseurl }}/assets/images/post_245/console-06-issued.jpg)

##### 3.3. Đọc chứng chỉ

Giờ chứng chỉ đã được cấp, hãy xem các thông tin quan trọng của nó:

```bash
aws acm describe-certificate --certificate-arn $CERT --query "Certificate.{Domain:DomainName,SANs:SubjectAlternativeNames,Status:Status,Type:Type,Issuer:Issuer,KeyAlgorithm:KeyAlgorithm,NotBefore:NotBefore,NotAfter:NotAfter,InUseBy:InUseBy,RenewalEligibility:RenewalEligibility,Export:Options.Export}"
```

```json
{
    "Domain": "api.example.com",
    "SANs": [
        "api.example.com",
        "www.example.com"
    ],
    "Status": "ISSUED",
    "Type": "AMAZON_ISSUED",
    "Issuer": "Amazon",
    "KeyAlgorithm": "RSA-2048",
    "NotBefore": "2026-12-12T12:31:32+07:00",
    "NotAfter": "2027-06-28T13:31:32+07:00",
    "InUseBy": [],
    "RenewalEligibility": "INELIGIBLE",
    "Export": "DISABLED"
}
```

Kết quả có ba điểm đáng nói:

- Chứng chỉ có hạn dùng **198 ngày**, tính từ `NotBefore` tới `NotAfter`. `NotBefore` được đặt lùi 1 giờ so với lúc cấp, để những máy có đồng hồ chạy hơi chậm vẫn chấp nhận chứng chỉ. Ngành chứng chỉ đang rút ngắn thời hạn tối đa của chứng chỉ theo từng giai đoạn, nên đừng nghĩ tới chuyện tự gia hạn bằng tay, hãy để ACM lo.
- `RenewalEligibility` đang là `INELIGIBLE` (chưa đủ điều kiện gia hạn), vì chứng chỉ **chưa được dùng ở đâu** (`InUseBy` rỗng). ACM chỉ tự gia hạn những chứng chỉ đang gắn vào một dịch vụ AWS. Ở mục 8.2, sau khi gắn vào ALB, bạn sẽ thấy giá trị này đổi.
- Hai bản ghi CNAME xác minh **phải được giữ nguyên** trong DNS. Mỗi lần gia hạn, ACM sẽ tra lại chúng; nếu bạn xoá đi, ACM không gia hạn được và chứng chỉ sẽ hết hạn.

#### 4. Gắn chứng chỉ vào ALB trên console

Có chứng chỉ rồi, nhưng nó chưa phục vụ ai. Để ALB nói được HTTPS, ta cần thêm một **listener** mới: một "cổng nghe" ở cổng 443, dùng giao thức HTTPS, gắn với chứng chỉ vừa xin. (Ở Bài 17, ta đã quen với listener HTTP:80 và các rule của nó.)

##### 4.1. Thêm listener HTTPS:443

Vào **EC2 → Load balancers**, chọn `todo-asg-tf-alb`, mở tab **Listeners and rules**, rồi bấm **Add listener**. Đổi **Protocol** thành `HTTPS`; ô port tự đổi sang 443. Ở **Default action**, chọn Forward tới target group `todo-asg-tf-tg`, giống như listener HTTP đang làm:

![Add listener: HTTPS:443; Pre-routing action: No pre-routing action; Routing action: Forward to target groups todo-asg-tf-tg]({{ site.baseurl }}/assets/images/post_245/console-07-listener-https.jpg)

Kéo xuống phần **Secure listener settings**. Đây là phần riêng của listener HTTPS, nơi bạn chọn chứng chỉ và các phiên bản TLS được chấp nhận:

![Security policy ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09 (Recommended); Default SSL/TLS server certificate: From ACM, api.example.com]({{ site.baseurl }}/assets/images/post_245/console-08-listener-tls.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Protocol / Port** | ALB nghe ở giao thức và cổng nào | HTTPS / 443 | |
| **Pre-routing action** | Việc ALB làm trước khi chuyển request đi, ví dụ bắt người dùng đăng nhập qua OIDC hay Cognito, hay kiểm tra JWT mà client gửi lên | No pre-routing action | Khi muốn ALB chặn người chưa đăng nhập ngay từ cửa, trước khi request tới app |
| **Routing action** | Forward, Redirect hay Fixed response, giống Bài 17 | Forward tới `todo-asg-tf-tg` | |
| **Security policy** | Những phiên bản TLS và bộ mã hoá mà ALB chấp nhận | `ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09` (Recommended): nhận TLS 1.3 và 1.2, chỉ dùng các bộ mã hoá đã được chọn lọc, và có cơ chế trao đổi khoá chống được máy tính lượng tử (PQ) | Khi phải phục vụ client rất cũ: chọn policy cho phép TLS 1.0/1.1 (kém an toàn hơn). Khi ngành của bạn yêu cầu chuẩn FIPS: chọn policy FIPS |
| **Default SSL/TLS server certificate** | Chứng chỉ ALB dùng khi client không gửi SNI, hay gửi một tên không khớp với chứng chỉ nào | From ACM, `api.example.com` | Khi dùng chứng chỉ mua ngoài: import nó vào ACM (hay vào IAM, cách cũ) |
| **Mutual authentication (mTLS)** | Bắt cả client cũng phải trình chứng chỉ | Tắt | API giữa các công ty với nhau, thiết bị IoT |

Bấm **Add listener**.

##### 4.2. Chuyện thật: listener có rồi mà không vào được

Ngay sau khi thêm listener, trang ALB hiện một cảnh báo màu vàng:

![Cảnh báo Reachability may be impacted: Misconfigured security group rules]({{ site.baseurl }}/assets/images/post_245/console-09-reachability.jpg)

Nếu bỏ qua cảnh báo và thử gọi HTTPS, bạn sẽ thấy nó đúng:

```bash
curl -sS -m 10 https://api.$DOMAIN/health
```

```
curl: (28) Connection timed out after 10004 milliseconds
```

Nguyên nhân là Security Group của ALB (tạo ở Bài 18) chỉ mở cổng **80**. Gói tin tới cổng 443 bị Security Group lặng lẽ bỏ đi, không có phản hồi nào, nên `curl` cứ chờ cho tới khi hết 10 giây. Đây là lỗi rất phổ biến vì hai việc nằm ở hai chỗ khác nhau: thêm listener là cấu hình của **ALB**, còn cho phép traffic vào cổng là cấu hình của **Security Group**. Thiếu một trong hai là không chạy. Mục tiếp theo mở cổng bằng CLI.

#### 5. Bằng CLI: mở cổng, kiểm tra TLS, chuyển hướng

Phần này hoàn thiện cấu hình HTTPS bằng CLI, đồng thời đi sâu hơn vào những gì thực sự xảy ra khi client kết nối: chứng chỉ trông thế nào từ phía client, những lỗi nào hay gặp, và cách chuyển người dùng từ HTTP sang HTTPS.

##### 5.1. Mở cổng 443

Tìm Security Group của ALB, thêm một rule cho phép cổng 443 từ mọi nơi, rồi gọi lại HTTPS:

```bash
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-asg-alb-sg --query "SecurityGroups[0].GroupId" --output text)
aws ec2 authorize-security-group-ingress --group-id $SG \
  --ip-permissions 'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0,Description=HTTPS}]' \
  --query 'SecurityGroupRules[0].SecurityGroupRuleId' --output text
curl -s https://api.$DOMAIN/health; echo
curl -s https://api.$DOMAIN/api/info; echo
```

```
sgr-0231ca8d1edc1d6fc
{"status": "ok"}
{"version": "v2", "host": "ip-10-0-10-39.ap-southeast-1.compute.internal"}
```

HTTPS đã chạy. Để ý rằng ta không hề đụng tới máy chạy API: nó vẫn chỉ nói HTTP, còn phần HTTPS dừng lại ở ALB, đúng như sơ đồ ở mục 1.

##### 5.2. Xem bắt tay TLS

"Chạy được" chưa đủ, ta muốn biết kết nối thực sự dùng phiên bản TLS nào. Tuỳ chọn `-v` của `curl` in ra chi tiết quá trình kết nối; lệnh dưới chỉ lọc ra những dòng quan trọng:

```bash
curl -v https://api.$DOMAIN/health 2>&1 | grep -E "Connected|ALPN|SSL connection|< HTTP"
```

```
* Connected to api.example.com (47.131.x.x) port 443
* ALPN: curl offers h2,http/1.1
* SSL connection using TLSv1.3 / AEAD-AES128-GCM-SHA256 / [blank] / UNDEF
* ALPN: server accepted h2
< HTTP/2 200
```

Kết nối dùng **TLS 1.3**, phiên bản mới nhất. Ngoài ra còn một lợi ích bất ngờ: `curl` đề nghị dùng HTTP/2 (`h2`) và ALB đồng ý (`ALPN: server accepted h2`), nên request đi bằng **HTTP/2**. Bạn có HTTP/2 với client mà không phải làm gì thêm, trong khi app phía sau vẫn chạy HTTP/1.1 như cũ.

Tiếp theo, xem chính chứng chỉ mà ALB gửi cho client. Lệnh `openssl s_client` mở một kết nối TLS và in ra chuỗi chứng chỉ; lệnh thứ hai đọc các trường quan trọng của chứng chỉ đầu tiên:

```bash
openssl s_client -connect api.$DOMAIN:443 -servername api.$DOMAIN -showcerts </dev/null 2>/dev/null \
  | grep -E "^ *[0-9] s:|^ *i:|Protocol  *:"
openssl s_client -connect api.$DOMAIN:443 -servername api.$DOMAIN </dev/null 2>/dev/null \
  | openssl x509 -noout -text | grep -E "Issuer:|Not Before|Not After|Subject:|DNS:"
```

```
 0 s:/CN=api.example.com
   i:/C=US/O=Amazon/CN=Amazon RSA 2048 S21
 1 s:/C=US/O=Amazon/CN=Amazon RSA 2048 S21
   i:/C=US/O=Amazon/CN=Amazon Root CA 1
 2 s:/C=US/O=Amazon/CN=Amazon Root CA 1
   i:/C=US/ST=Arizona/L=Scottsdale/O=Starfield Technologies, Inc./CN=Starfield Services Root Certificate Authority - G2
    Protocol  : TLSv1.3
        Issuer: C=US, O=Amazon, CN=Amazon RSA 2048 S21
            Not Before: Dec 12 05:31:32 2026 GMT
            Not After : Jun 28 06:31:32 2027 GMT
        Subject: CN=api.example.com
                DNS:api.example.com, DNS:www.example.com
```

Cách đọc kết quả:

- ALB gửi một **chuỗi** gồm 3 chứng chỉ. Mỗi chứng chỉ có dòng `s:` (chủ sở hữu) và dòng `i:` (ai ký). Chứng chỉ số 0 là của ta, được ký bởi `Amazon RSA 2048 S21`. Chứng chỉ số 1 và 2 là các CA trung gian của Amazon. Trình duyệt lần theo chuỗi này, từ chứng chỉ của ta đi ngược lên, cho tới khi gặp một CA gốc mà nó có sẵn trong danh sách tin tưởng.
- Dòng `DNS:` chính là danh sách SAN, gồm đúng hai tên ta đã xin.
- Tuỳ chọn `-servername` gửi SNI. Nếu bỏ tuỳ chọn này, ALB không biết client muốn tên nào và sẽ dùng chứng chỉ mặc định của listener.

##### 5.3. Ba lỗi hay gặp

Chứng chỉ chỉ hợp lệ với những tên có trong SAN. Để thấy điều đó ảnh hưởng thế nào, thử gọi HTTPS bằng ba tên khác nhau: tên DNS gốc của ALB, `www` (có trong SAN), và một tên không có trong SAN. Vì `www` và `other` chưa có bản ghi DNS, ta dùng `--resolve` để bảo `curl` kết nối thẳng tới IP của ALB:

```bash
ALB_IP=$(dig +short $(terraform -chdir=infra/asg output -raw api_url | sed 's#http://##') | head -1)
curl -sS https://todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com/health
curl -s --resolve www.$DOMAIN:443:$ALB_IP https://www.$DOMAIN/health; echo
curl -sS --resolve other.$DOMAIN:443:$ALB_IP https://other.$DOMAIN/health
```

```
curl: (60) SSL: no alternative certificate subject name matches target host name 'todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com'
{"status": "ok"}
curl: (60) SSL: no alternative certificate subject name matches target host name 'other.example.com'
```

Giải thích từng trường hợp:

- **Gọi bằng tên DNS của ALB** thì lỗi, vì chứng chỉ chỉ chứa `api` và `www`. Đây là lỗi người mới hay gặp khi trước đây quen gọi API bằng tên ALB. Từ khi có HTTPS, client phải gọi bằng tên miền của bạn.
- **Gọi bằng `www`** thì chạy, vì `www` nằm trong SAN.
- **Gọi bằng một tên không có trong chứng chỉ** thì lỗi. Muốn phục vụ thêm tên mới, bạn cần một chứng chỉ có chứa tên đó, hoặc thêm chứng chỉ thứ hai vào listener (mục 7).

Tiếp theo, kiểm tra xem security policy có thực sự chặn các phiên bản TLS cũ không. Lệnh dưới ép `openssl` kết nối lần lượt bằng TLS 1.1, 1.2 và 1.3:

```bash
for v in tls1_1 tls1_2 tls1_3; do
  openssl s_client -connect api.$DOMAIN:443 -servername api.$DOMAIN -$v </dev/null 2>&1 | grep -E "alert|Protocol  *:"
done
```

```
...:SSL routines:ST_CONNECT:tlsv1 alert protocol version:...
    Protocol  : TLSv1.1
    Protocol  : TLSv1.2
    Protocol  : TLSv1.3
```

Kết nối TLS 1.1 bị ALB từ chối với thông báo `alert protocol version` (dòng `Protocol : TLSv1.1` chỉ là phiên bản mà client đã cố dùng). TLS 1.2 và 1.3 kết nối thành công, đúng với security policy chỉ chấp nhận hai phiên bản này.

##### 5.4. Chuyển HTTP sang HTTPS

HTTPS đã chạy, nhưng listener HTTP:80 vẫn đang **forward** request tới app như cũ. Nghĩa là ai gõ `http://` thì vẫn dùng kết nối không mã hoá, và HTTPS chỉ có tác dụng với ai tự nhớ gõ `https://`. Ta đổi hành động mặc định của listener HTTP thành **redirect**: thay vì phục vụ, nó trả mã 301 kèm địa chỉ HTTPS tương ứng, và trình duyệt sẽ tự đi theo.

Cấu hình redirect được viết trong file `redirect.json`:

```json
[
  {
    "Type": "redirect",
    "RedirectConfig": {
      "Protocol": "HTTPS",
      "Port": "443",
      "Host": "#{host}",
      "Path": "/#{path}",
      "Query": "#{query}",
      "StatusCode": "HTTP_301"
    }
  }
]
```

Các giá trị `#{host}`, `#{path}`, `#{query}` là biến của ALB, được thay bằng phần tương ứng của request gốc. Nhờ vậy, `http://api.example.com/api/todos?page=2` sẽ được chuyển sang đúng `https://api.example.com/api/todos?page=2`, không bị mất đường dẫn hay tham số. Mã `HTTP_301` nghĩa là "đã chuyển hẳn", trình duyệt sẽ nhớ và lần sau tự đi thẳng tới HTTPS.

Tìm ARN của ALB và của listener cổng 80, rồi thay hành động mặc định:

```bash
LB=$(aws elbv2 describe-load-balancers --names todo-asg-tf-alb --query "LoadBalancers[0].LoadBalancerArn" --output text)
HTTP_LISTENER=$(aws elbv2 describe-listeners --load-balancer-arn $LB --query "Listeners[?Port==\`80\`].ListenerArn" --output text)
aws elbv2 modify-listener --listener-arn $HTTP_LISTENER --default-actions file://redirect.json \
  --query "Listeners[0].DefaultActions[0].RedirectConfig"
```

```json
{
    "Protocol": "HTTPS",
    "Port": "443",
    "Host": "#{host}",
    "Path": "/#{path}",
    "Query": "#{query}",
    "StatusCode": "HTTP_301"
}
```

Lệnh trả về ngay, nhưng trong lab, phải khoảng **20 giây** sau thì các nút của ALB mới thực sự trả 301. Nếu thử ngay mà vẫn thấy app trả lời qua HTTP, hãy chờ một chút. Sau đó, thử hai việc: xem mã trả về và địa chỉ được chuyển tới, rồi để `curl` tự đi theo redirect (`-L`) xem có tới được app không:

```bash
curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" "http://api.$DOMAIN/api/todos?page=2"
curl -sL -w "\n%{num_redirects} redirect, %{url_effective}\n" http://api.$DOMAIN/api/todos
```

```
301 https://api.example.com:443/api/todos?page=2
[]
1 redirect, https://api.example.com:443/api/todos
```

Request HTTP nhận mã 301 và được chuyển sang HTTPS với đường dẫn và query giữ nguyên. Khi đi theo redirect, `curl` tới được app sau đúng 1 lần chuyển, và nhận về danh sách todo (đang rỗng). Trên console, tab Listeners giờ hiện rõ hai listener với hai vai trò khác nhau:

![Listeners and rules (2): HTTP:80 Redirect to HTTPS://#{host}:443/#{path}?#{query} Status code HTTP_301; HTTPS:443 Forward to target group todo-asg-tf-tg]({{ site.baseurl }}/assets/images/post_245/console-10-listeners.jpg)

##### 5.5. Chuyện thật: POST qua redirect bị mất body

Redirect chạy tốt với GET, nhưng có một cái bẫy với các request có body như POST. Thử tạo một todo qua địa chỉ HTTP, để `curl` tự đi theo redirect, và quan sát cả hai lần gửi:

```bash
curl -sL -v -X POST http://api.$DOMAIN/api/todos -H "Content-Type: application/json" -d '{"title":"x"}' 2>&1 \
  | grep -E "^> (POST|GET)|^> Content-Length|^< HTTP|Issue another"
```

```
> POST /api/todos HTTP/1.1
> Content-Length: 13
< HTTP/1.1 301 Moved Permanently
* Issue another request to this URL: 'https://api.example.com:443/api/todos'
> POST /api/todos HTTP/2
< HTTP/2 400
```

Lần gửi đầu tới HTTP có body 13 byte (`Content-Length: 13`). ALB trả 301. Lần gửi thứ hai tới HTTPS vẫn là POST, nhưng **không còn body** (không có dòng `Content-Length`), nên app trả 400 vì thiếu dữ liệu. Đây không phải lỗi của `curl`: theo chuẩn HTTP, khi gặp mã 301 hay 302, client được phép bỏ body, thậm chí đổi POST thành GET, và hầu hết client đều làm vậy. Có hai mã redirect khác là 307 và 308 bắt client giữ nguyên method và body, nhưng ALB chỉ hỗ trợ `HTTP_301` và `HTTP_302`.

Có thể bảo `curl` gửi lại body bằng tuỳ chọn `--post301`:

```bash
curl -sL --post301 -X POST -w "\n%{http_code}\n" http://api.$DOMAIN/api/todos \
  -H "Content-Type: application/json" -d '{"title":"x"}'
```

```
{"id": 1, "title": "x", "created_at": 1797057348}
201
```

Lần này todo được tạo thành công (mã 201). Nhưng bạn không thể bắt mọi client trên đời bật một tuỳ chọn như vậy. Bài học rút ra: redirect HTTP sang HTTPS là dành cho **người dùng gõ địa chỉ** vào trình duyệt. Mọi client gọi API, như app mobile, frontend hay các service khác, phải được **cấu hình dùng thẳng `https://`** ngay từ đầu.

#### 6. Làm bằng Terraform

Đến đây HTTPS đã chạy, nhưng toàn bộ được làm bằng tay. Stack `infra/asg` vẫn được quản lý bằng Terraform, và việc trộn thay đổi bằng tay với Terraform sẽ gây rắc rối. Phần này cho thấy rắc rối đó, rồi đưa toàn bộ cấu hình HTTPS vào code.

##### 6.1. Drift: Terraform chỉ thấy cái nó quản lý

Sau các bước làm tay ở trên, chạy `plan` của stack `infra/asg` để xem Terraform nghĩ gì:

```bash
terraform -chdir=infra/asg plan
```

```
  # aws_lb_listener.http will be updated in-place
  ~ resource "aws_lb_listener" "http" {
        id                                                                  = "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-asg-tf-alb/b138edb825d56583/47cbc1f63f0b3e78"
        # (18 unchanged attributes hidden)

      ~ default_action {
          + target_group_arn = "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-asg-tf-tg/6fbe0d1433334686"
          ~ type             = "redirect" -> "forward"
            # (1 unchanged attribute hidden)

            # (1 unchanged block hidden)
        }
    }

Plan: 0 to add, 1 to change, 0 to destroy.
```

Plan này cho thấy hai vấn đề:

- Listener HTTP nằm trong state của Terraform, nên Terraform phát hiện nó đã bị đổi sang redirect, và muốn **đổi ngược lại** thành forward theo code cũ. Nếu ai đó chạy `apply` lúc này, việc chuyển hướng sang HTTPS sẽ biến mất.
- Listener HTTPS và rule mở cổng 443 được tạo bằng tay nên **không có trong state**. Terraform hoàn toàn không biết chúng tồn tại, nên chúng không xuất hiện trong plan. Nếu sau này có người xoá stack bằng `destroy`, chúng cũng không được dọn cùng.

Cách giải quyết là đưa cả hai thứ vào code. Ở đây, ta xoá các bản làm tay trước, để Terraform tự tạo lại chúng. Nếu không xoá, Terraform sẽ báo lỗi khi tạo, vì không thể có hai listener cùng cổng 443, và không thể có hai rule Security Group giống hệt nhau:

```bash
HTTPS_LISTENER=$(aws elbv2 describe-listeners --load-balancer-arn $LB --query "Listeners[?Port==\`443\`].ListenerArn" --output text)
aws elbv2 delete-listener --listener-arn $HTTPS_LISTENER && echo OK
aws ec2 revoke-security-group-ingress --group-id $SG --security-group-rule-ids sgr-0231ca8d1edc1d6fc --query Return
```

```
OK
true
```

Xoá rồi tạo lại là cách đơn giản cho lab, nhưng ở hệ thống thật thì không nên, vì HTTPS sẽ bị gián đoạn vài phút (mục 6.4 sẽ đo khoảng thời gian này). Cách đúng là dùng khối `import` của Terraform, để đưa tài nguyên đang có vào state mà không tạo lại. Ví dụ:

```hcl
import {
  to = aws_lb_listener.https
  id = "arn:aws:elasticloadbalancing:...:listener/app/todo-asg-tf-alb/..." # ARN của listener làm tay
}
```

Quy trình là: viết khối `import` cùng với code của tài nguyên, chạy `plan`, chỉnh code cho tới khi plan báo không còn thay đổi nào (tức code đã mô tả đúng tài nguyên đang có), rồi `apply`. Bài này chọn xoá cho đơn giản.

Riêng listener HTTP thì **giữ nguyên** dạng redirect, không cần xoá, vì code mới ở mục 6.2 cũng cấu hình nó là redirect.

##### 6.2. Code

Đầu tiên, Terraform cần biết tên miền để xin chứng chỉ và tìm hosted zone. Thêm biến `domain` vào `variables.tf`, và gán giá trị trong `terraform.tfvars`:

```hcl
variable "domain" {
  description = "Tên miền có public hosted zone trên Route 53 (Bài 20)"
  type        = string
}
```

```hcl
domain      = "example.com"
```

Toàn bộ phần HTTPS nằm trong một file mới, `infra/asg/https.tf`. File này làm lại đúng các bước ở mục 3 tới 5 theo thứ tự: xin chứng chỉ, tạo CNAME xác minh, chờ chứng chỉ được cấp, tạo listener HTTPS, và mở cổng 443:

```hcl
# Bài 22: chứng chỉ ACM (xác minh qua DNS) + listener HTTPS cho ALB.
data "aws_route53_zone" "main" {
  name         = var.domain
  private_zone = false
}

resource "aws_acm_certificate" "api" {
  domain_name               = "api.${var.domain}"
  subject_alternative_names = ["www.${var.domain}"]
  validation_method         = "DNS"
  key_algorithm             = "RSA_2048"

  tags = { Name = "todo-api" }

  # Đổi tên miền là phải xin chứng chỉ mới: tạo cái mới, gắn vào listener, rồi mới xoá cái cũ.
  lifecycle {
    create_before_destroy = true
  }
}

# Mỗi tên trong chứng chỉ cần một bản ghi CNAME xác minh.
resource "aws_route53_record" "cert_validation" {
  for_each = {
    for o in aws_acm_certificate.api.domain_validation_options : o.domain_name => o
  }

  zone_id         = data.aws_route53_zone.main.zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true # bản ghi có thể đã có sẵn (cùng tài khoản, cùng tên miền thì ACM cho CNAME giống nhau)
}

# Không tạo gì cả: chỉ chờ tới khi chứng chỉ chuyển sang ISSUED.
resource "aws_acm_certificate_validation" "api" {
  certificate_arn         = aws_acm_certificate.api.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09"
  certificate_arn   = aws_acm_certificate_validation.api.certificate_arn # đợi ISSUED rồi mới gắn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

resource "aws_vpc_security_group_ingress_rule" "alb_https" {
  security_group_id = aws_security_group.alb.id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}
```

Listener HTTP trong `lb.tf` được sửa từ forward thành redirect, giống cấu hình đã làm bằng CLI ở mục 5.4:

```hcl
# Bài 22: cổng 80 không phục vụ nữa, chỉ chuyển sang HTTPS.
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      protocol    = "HTTPS"
      port        = "443"
      status_code = "HTTP_301"
      # host, path, query mặc định giữ nguyên như request gốc
    }
  }
}
```

Cuối cùng, thêm hai output vào `outputs.tf`:

```hcl
output "https_url" { value = "https://api.${var.domain}" }
output "certificate_arn" { value = aws_acm_certificate.api.arn }
```

Phần khó hiểu nhất của code này là cách các khối liên kết với nhau để mọi thứ được tạo đúng thứ tự. Bảng dưới giải thích vai trò của từng khối:

| Khối | Vai trò | Ghi chú |
|---|---|---|
| `aws_acm_certificate` | Xin chứng chỉ | Vừa tạo xong thì chứng chỉ ở trạng thái `PENDING_VALIDATION`; thuộc tính `domain_validation_options` cho biết các CNAME cần tạo |
| `aws_route53_record.cert_validation` | Tạo CNAME xác minh, mỗi tên một bản ghi | Dùng `for_each` để lặp qua từng tên; cần `allow_overwrite` vì CNAME có thể đã tồn tại |
| `aws_acm_certificate_validation` | **Chờ** cho tới khi chứng chỉ chuyển sang `ISSUED` | Không tạo ra tài nguyên AWS thật nào. Listener lấy ARN chứng chỉ từ khối này, nhờ đó Terraform đợi chứng chỉ được cấp rồi mới tạo listener |
| `aws_lb_listener.https` | Listener ở cổng 443 | Gắn một chứng chỉ chưa được cấp vào listener sẽ báo lỗi, nên khối này phải đi sau khối chờ |
| `create_before_destroy` | Khi phải thay chứng chỉ, tạo cái mới trước rồi mới xoá cái cũ | Nhờ vậy listener không bao giờ bị bỏ trống chứng chỉ |

Một chi tiết nhỏ: mô tả (`description`) của Security Group `todo-asg-alb-sg` vẫn ghi "HTTP 80", dù giờ nó mở cả cổng 443. Cứ để vậy, vì AWS không cho sửa mô tả của Security Group. Nếu bạn đổi mô tả trong code, Terraform sẽ phải **xoá và tạo lại** Security Group, kéo theo việc tạo lại cả ALB.

##### 6.3. Plan và apply

Xem trước kế hoạch:

```bash
terraform -chdir=infra/asg plan -out tfplan
```

<details markdown="1">
<summary>Trích plan</summary>

```
  # aws_acm_certificate.api will be created
  + resource "aws_acm_certificate" "api" {
      + arn                       = (known after apply)
      + domain_name               = "api.example.com"
      + domain_validation_options = [
          + {
              + domain_name           = "api.example.com"
              + resource_record_name  = (known after apply)
              + resource_record_type  = (known after apply)
              + resource_record_value = (known after apply)
            },
          + {
              + domain_name           = "www.example.com"
              + resource_record_name  = (known after apply)
              + resource_record_type  = (known after apply)
              + resource_record_value = (known after apply)
            },
        ]
      + key_algorithm             = "RSA_2048"
      + not_after                 = (known after apply)
      + subject_alternative_names = [
          + "api.example.com",
          + "www.example.com",
        ]
      + tags_all                  = {
          + "ManagedBy" = "terraform"
          + "Name"      = "todo-api"
          + "Project"   = "aws-lab"
        }
      ...
    }

  # aws_acm_certificate_validation.api will be created
  # aws_lb_listener.https will be created
  # aws_route53_record.cert_validation["api.example.com"] will be created
  # aws_route53_record.cert_validation["www.example.com"] will be created
  # aws_vpc_security_group_ingress_rule.alb_https will be created

Plan: 6 to add, 0 to change, 0 to destroy.
```
</details>

Plan tạo 6 tài nguyên mới. Điều đáng chú ý là `aws_lb_listener.http` **không còn** trong plan. Lý do: ta đã đổi nó thành redirect bằng CLI ở mục 5.4, với đúng các giá trị mà code mới mô tả, nên giữa code và thực tế không còn gì khác nhau. Apply:

```bash
terraform -chdir=infra/asg apply tfplan
```

```
aws_acm_certificate.api: Creation complete after 9s [id=arn:aws:acm:ap-southeast-1:111122223333:certificate/da1f7cd3-7e79-438a-a248-64a5149de374]
aws_route53_record.cert_validation["www.example.com"]: Creation complete after 32s [id=Z02464652Y9U835DDUAP6__d01171fe88fc459f64ad84c70713ed5c.www.example.com._CNAME]
aws_route53_record.cert_validation["api.example.com"]: Creation complete after 32s [id=Z02464652Y9U835DDUAP6__fbf7e4bd11beb297ab94c56048c11ea2.api.example.com._CNAME]
aws_acm_certificate_validation.api: Creation complete after 1s [id=2026-12-12 06:37:39.398 +0000 UTC]
aws_lb_listener.https: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-asg-tf-alb/b138edb825d56583/f9eff49806ebd212]
...
Apply complete! Resources: 6 added, 0 changed, 0 destroyed.

Outputs:

certificate_arn = "arn:aws:acm:ap-southeast-1:111122223333:certificate/da1f7cd3-7e79-438a-a248-64a5149de374"
https_url = "https://api.example.com"
...
```

Toàn bộ chỉ mất **45 giây**. Bất ngờ nhất là bước chờ xác minh chỉ mất **1 giây**, trong khi ở mục 3.2 phải chờ 32 giây. Nếu so tên các bản ghi CNAME (`_fbf7e4bd...api` và `_d01171fe...www`), bạn sẽ thấy chúng **giống hệt** CNAME của chứng chỉ làm trên console. Với cùng một tài khoản và cùng một tên miền, ACM luôn yêu cầu cùng một bản ghi xác minh. Bản ghi đó đã có sẵn từ mục 3.2, nên ACM xác minh được gần như ngay lập tức. Đây cũng là lý do code phải có `allow_overwrite = true`: thiếu nó, Terraform sẽ báo lỗi vì bản ghi đã tồn tại.

##### 6.4. Listener mới cần thời gian

Apply báo xong, nhưng như mục 6.1 đã nói, xoá rồi tạo lại listener sẽ làm HTTPS gián đoạn. Để đo khoảng gián đoạn đó, tôi chạy một vòng lặp gọi HTTPS mỗi 5 giây ngay sau khi apply:

```bash
while :; do echo "$(date +%T) $(curl -sS -m 5 -o /dev/null -w '%{http_code}' https://api.$DOMAIN/health 2>&1 | tail -c 40)"; sleep 5; done
```

```
13:38:08 port 443 after 96 ms: Couldn't connect to server
...
13:39:14 port 443 after 98 ms: Couldn't connect to server
13:39:20 200
```

Apply xong lúc 13:37:46, nhưng tới 13:39:20, tức khoảng **1,5 phút** sau, các nút của ALB mới bắt đầu nhận kết nối ở cổng 443. Trong lúc đó, client bị từ chối ngay lập tức (`Couldn't connect`, chỉ sau chưa tới 100 ms), khác với lỗi Security Group ở mục 4.2 nơi client phải chờ tới hết giờ. Một phút rưỡi không có HTTPS là quá lâu với hệ thống thật, và đó chính là lý do mục 6.1 khuyên dùng `import` thay vì xoá rồi tạo lại.

Khi HTTPS đã chạy lại, kiểm tra ba điều: app trả lời qua HTTPS, HTTP vẫn chuyển hướng, và chứng chỉ đang dùng là chứng chỉ do Terraform tạo:

```bash
curl -s https://api.$DOMAIN/api/info; echo
curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" http://api.$DOMAIN/health
openssl s_client -connect api.$DOMAIN:443 -servername api.$DOMAIN </dev/null 2>/dev/null | openssl x509 -noout -serial -subject
```

```
{"version": "v2", "host": "ip-10-0-10-39.ap-southeast-1.compute.internal"}
301 https://api.example.com:443/health
serial=415DAB6FB9D324AE4609B44F977A2F3B
subject= /CN=api.example.com
```

Cả ba đều đúng. Số serial của chứng chỉ mà ALB gửi ra khớp với chứng chỉ do Terraform tạo (`describe-certificate` hiện nó dưới dạng `41:5d:ab:6f:...`).

##### 6.5. Xoá chứng chỉ làm trên console

Giờ có hai chứng chỉ cho cùng tên: một xin trên console ở mục 3, một do Terraform tạo. Chứng chỉ console không còn cần nữa. Có một quy tắc an toàn của ACM đáng biết ở đây. Nếu thử xoá chứng chỉ console **trước khi** Terraform tạo listener mới, tức lúc nó vẫn còn gắn vào listener HTTPS làm tay, ACM sẽ từ chối:

```bash
aws acm delete-certificate --certificate-arn $CERT
```

```
aws: [ERROR]: An error occurred (ResourceInUseException) when calling the DeleteCertificate operation: Certificate arn:aws:acm:ap-southeast-1:111122223333:certificate/835eaf76-9fb8-47ae-a4e4-a4d0f6578e8f in account 111122223333 is in use.
```

ACM không cho xoá một chứng chỉ đang được dùng, để tránh việc lỡ tay làm sập HTTPS. Bây giờ listener đã dùng chứng chỉ của Terraform, nên chứng chỉ console không còn gắn vào đâu. Liệt kê để chắc chắn rồi xoá:

```bash
aws acm list-certificates --query "CertificateSummaryList[].[DomainName,Status,InUse]" --output text
aws acm delete-certificate --certificate-arn $CERT && echo OK
```

```
api.example.com	ISSUED	False
api.example.com	ISSUED	True
OK
```

Danh sách có hai chứng chỉ cùng tên: cái có `InUse` là `False` là chứng chỉ console (không còn dùng), cái `True` là chứng chỉ Terraform. Lệnh xoá thành công.

#### 7. Nhiều tên miền trên một ALB

Lab này chỉ có một chứng chỉ cho hai tên. Nhưng trong thực tế, một ALB thường phục vụ nhiều ứng dụng với nhiều tên miền khác nhau, và chạy một ALB riêng cho mỗi tên miền thì rất tốn tiền. Phần này giải thích cách một ALB dùng được nhiều chứng chỉ.

Mỗi listener HTTPS có **một chứng chỉ mặc định**, và bạn có thể gắn thêm nhiều chứng chỉ khác: trên console là mục **Listener certificates**, bằng CLI là lệnh `aws elbv2 add-listener-certificates`, còn trong Terraform là tài nguyên `aws_lb_listener_certificate`. Khi client kết nối, nó gửi tên miền muốn vào qua SNI, và ALB chọn chứng chỉ khớp với tên đó. Nhờ vậy, một ALB phục vụ được cả `api.example.com` lẫn `shop.example.org`, mỗi tên một chứng chỉ riêng.

Tuỳ tình huống, bạn có ba cách để một ALB phục vụ nhiều tên:

| Cách | Khi nào dùng |
|---|---|
| Một chứng chỉ có nhiều tên trong SAN | Vài tên cố định, cùng một chủ sở hữu (như lab này) |
| Chứng chỉ wildcard `*.example.com` | Nhiều subdomain cùng một cấp, thường xuyên thêm bớt |
| Nhiều chứng chỉ trên cùng listener (nhờ SNI) | Nhiều tên miền khác hẳn nhau, hay mỗi tên do một đội riêng quản lý |

#### 8. Kiểm tra: HTTPS có đúng không

Phần kiểm tra đi qua ba mức như các bài trước: đọc lại cấu hình xem có sai sót không, hỏi AWS về trạng thái chứng chỉ, và thử thật.

##### 8.1. Đọc lại cấu hình

Ba lệnh dưới liệt kê các listener của ALB, các rule inbound của Security Group, và kiểm tra Terraform còn thấy lệch gì không (`-detailed-exitcode` trả về 0 khi không có thay đổi nào):

```bash
aws elbv2 describe-listeners --load-balancer-arn $LB \
  --query "Listeners[].[Port,Protocol,SslPolicy,Certificates[0].CertificateArn,DefaultActions[0].Type]" --output table
aws ec2 describe-security-group-rules --filters Name=group-id,Values=$SG \
  --query "SecurityGroupRules[?!IsEgress].[FromPort,CidrIpv4]" --output text
terraform -chdir=infra/asg plan -detailed-exitcode >/dev/null; echo $?
```

```
+-----+--------+----------------------------------------------+--------------------------------------------------------------------------------------------+-----------+
|  80 |  HTTP  |  None                                        |  None                                                                                      |  redirect |
|  443|  HTTPS |  ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09  |  arn:aws:acm:ap-southeast-1:111122223333:certificate/da1f7cd3-7e79-438a-a248-64a5149de374  |  forward  |
+-----+--------+----------------------------------------------+--------------------------------------------------------------------------------------------+-----------+
80	0.0.0.0/0
443	0.0.0.0/0
0
```

Đối chiếu với những gì ta muốn: cổng 80 chỉ làm một việc là redirect; cổng 443 forward tới app, có chứng chỉ, và dùng security policy chỉ nhận TLS 1.2 trở lên; Security Group mở cả hai cổng; còn `plan` trả về 0, nghĩa là code và hạ tầng thực tế khớp nhau hoàn toàn.

##### 8.2. Hỏi AWS

Xem lại trạng thái chứng chỉ, lần này là chứng chỉ do Terraform tạo và đã gắn vào ALB:

```bash
aws acm describe-certificate --certificate-arn $(terraform -chdir=infra/asg output -raw certificate_arn) \
  --query "Certificate.{Status:Status,InUseBy:InUseBy,Renewal:RenewalEligibility,NotAfter:NotAfter,Validation:DomainValidationOptions[].ValidationStatus}"
```

```json
{
    "Status": "ISSUED",
    "InUseBy": [
        "arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/app/todo-asg-tf-alb/b138edb825d56583"
    ],
    "Renewal": "ELIGIBLE",
    "NotAfter": "2027-06-28T13:37:27+07:00",
    "Validation": [
        "SUCCESS",
        "SUCCESS"
    ]
}
```

So với mục 3.3, giờ `InUseBy` đã có ARN của ALB, và `Renewal` chuyển từ `INELIGIBLE` sang `ELIGIBLE`. Nghĩa là ACM sẽ tự gia hạn chứng chỉ này trước khi hết hạn, miễn là hai bản ghi CNAME xác minh vẫn còn trong DNS. Với những chứng chỉ không tự gia hạn được (như chứng chỉ import), bạn nên có cơ chế báo trước khi hết hạn: AWS Config có sẵn rule `acm-certificate-expiration-check`, và ACM cũng gửi sự kiện sắp hết hạn tới EventBridge.

##### 8.3. Thử thật

Các phép thử thật đã được làm ở mục 5 và 6.4: gọi HTTPS bằng `curl` nhận mã 200 qua HTTP/2, `openssl` cho thấy đúng chuỗi chứng chỉ và hai tên trong SAN, TLS 1.1 bị từ chối, và HTTP trả 301 với đường dẫn và query giữ nguyên. Cuối cùng, mở `https://api.example.com/api/info` trên trình duyệt: bạn sẽ thấy biểu tượng ổ khoá bên cạnh địa chỉ, và không còn cảnh báo "Not secure".

#### Dọn tài nguyên

Các bài tiếp theo (Bài 23 tới 26) chuyển sang S3 và frontend, không cần ALB; phải tới Bài 27 ta mới dùng lại nó. Vì vậy, xoá stack `infra/asg` để không tốn tiền. Chứng chỉ ACM và các CNAME xác minh nằm trong cùng stack nên sẽ được xoá theo:

```bash
terraform -chdir=infra/asg destroy
```

```
aws_route53_record.cert_validation["api.example.com"]: Destruction complete after 32s
aws_route53_record.cert_validation["www.example.com"]: Destruction complete after 32s
aws_acm_certificate.api: Destruction complete after 0s
aws_autoscaling_group.api: Destruction complete after 1m32s
...
Destroy complete! Resources: 21 destroyed.
```

Bản ghi `api` (Alias tới ALB vừa bị xoá) được tạo bằng console ở Bài 20, nên Terraform không quản lý nó. Xoá nó theo cách đã dùng ở phần dọn của Bài 20: đọc bản ghi ra, đổi thành change batch `DELETE`, rồi gửi lên:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --query "ResourceRecordSets[?Name=='api.$DOMAIN.']" > api-record.json
python3 -c 'import json;r=json.load(open("api-record.json"));print(json.dumps({"Changes":[{"Action":"DELETE","ResourceRecordSet":x} for x in r]}))' > delete-api.json
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://delete-api.json --query ChangeInfo.Status
```

Kiểm tra không còn gì sót lại: các bản ghi trong zone, số chứng chỉ, số load balancer và số máy:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --query "ResourceRecordSets[].[Name,Type]" --output text
aws acm list-certificates --query "length(CertificateSummaryList)"
aws elbv2 describe-load-balancers --query "length(LoadBalancers)"
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations[].Instances[])"
```

```
example.com.	NS
example.com.	SOA
0
0
0
```

Zone chỉ còn NS và SOA, không còn chứng chỉ, load balancer hay máy nào.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| Chứng chỉ ACM (console và Terraform) | Đã xoá | Không (chứng chỉ public miễn phí) |
| CNAME xác minh | Đã xoá cùng stack | Không đáng kể |
| Stack `infra/asg` (ALB, ASG, máy) | Đã xoá | Có, khoảng 0,057 USD/giờ |
| Bản ghi `api` | Đã xoá | Không đáng kể |
| Hosted zone | Giữ cho Bài 26 | 0,50 USD/tháng |

Code `https.tf` và listener redirect vẫn nằm trong `infra/asg`. Lần sau chạy `terraform apply`, HTTPS sẽ có lại ngay; lúc đó ACM sẽ cấp một chứng chỉ mới, và Terraform tạo lại các CNAME xác minh.

#### Tóm tắt

- **ACM** cấp chứng chỉ TLS public **miễn phí** và **tự gia hạn**, và private key không bao giờ rời khỏi AWS. Chứng chỉ là tài nguyên **theo region**: ALB ở region nào thì xin chứng chỉ ở region đó.
- Xác minh bằng **DNS**: mỗi tên trong chứng chỉ cần một bản ghi CNAME. Nếu zone nằm trên Route 53, chỉ cần bấm **Create records in Route 53**. Trong lab, từ lúc tạo CNAME tới khi chứng chỉ `ISSUED` mất **32 giây**. Phải giữ nguyên các CNAME này để ACM gia hạn được. Xác minh qua email đã bị đánh dấu deprecated.
- Chứng chỉ trong lab có hạn **198 ngày**, và chỉ chứng chỉ **đang được dùng** mới `ELIGIBLE` để tự gia hạn. ACM không cho xoá chứng chỉ đang gắn vào ALB (`ResourceInUseException`).
- HTTPS trên ALB cần đủ bốn thứ: **listener 443**, **chứng chỉ**, **security policy**, và **Security Group mở cổng 443**. Quên Security Group thì console cảnh báo "Reachability may be impacted" và client phải chờ tới timeout.
- ALB **giải mã TLS** rồi gửi HTTP thường tới máy phía sau, nên app không phải thay đổi gì. Client còn được dùng HTTP/2. Security policy khuyến nghị chỉ chấp nhận TLS 1.2 và 1.3.
- Gọi HTTPS bằng tên DNS của ALB, hay bằng một tên không có trong SAN, sẽ gặp lỗi chứng chỉ. Để phục vụ nhiều tên: dùng nhiều tên trong SAN, wildcard (chỉ phủ một cấp), hay nhiều chứng chỉ trên cùng listener nhờ **SNI**.
- Listener 80 **redirect 301** sang HTTPS và giữ nguyên host, path, query. Redirect làm request POST **mất body**, nên mọi client gọi API phải được cấu hình dùng thẳng `https://`.
- Với Terraform: `aws_acm_certificate`, cộng `aws_route53_record` (lặp `for_each` theo `domain_validation_options`), cộng `aws_acm_certificate_validation` (chờ chứng chỉ `ISSUED`), cộng `aws_lb_listener` HTTPS. Tài nguyên tạo bằng tay không có trong state nên Terraform không thấy; ở hệ thống thật, đưa chúng vào bằng khối `import`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Chứng chỉ cho CloudFront" | ACM ở **us-east-1** (CloudFront chỉ đọc chứng chỉ ở N. Virginia) |
| "Chứng chỉ cho ALB/NLB ở region X" | ACM ở **chính region X**; chứng chỉ không dùng chéo region được |
| "Chứng chỉ miễn phí, tự gia hạn, ít công quản lý nhất" | **ACM public** + xác minh **DNS** |
| "Chứng chỉ mua ở CA ngoài, sắp hết hạn" | Chứng chỉ **import** **không** tự gia hạn: phải import lại; theo dõi bằng AWS Config rule hay EventBridge |
| "Nhiều website với tên miền khác nhau trên một ALB" | Nhiều chứng chỉ trên listener HTTPS, nhờ **SNI** |
| "Mọi request HTTP phải chuyển sang HTTPS" | Listener 80 với action **redirect** (ALB), hay viewer protocol policy "Redirect HTTP to HTTPS" (CloudFront) |
| "Giảm tải việc mã hoá cho máy EC2" | **TLS termination** ở ALB |
| "Mã hoá từ đầu tới cuối, cả đoạn ALB → máy" | Target group dùng giao thức **HTTPS** (máy tự có chứng chỉ), hay NLB **TCP passthrough** |
| "Chỉ cho phép TLS 1.2 trở lên" | Chọn **security policy** của listener |
| "Chứng chỉ cho dịch vụ nội bộ, mTLS" | **AWS Private CA** |
| "Chứng chỉ ACM public có tải private key về máy chủ tự quản được không?" | Mặc định là không; chỉ được khi xin chứng chỉ với tuỳ chọn **export** |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy website tĩnh trên CloudFront và muốn dùng tên miền riêng với HTTPS. Họ đã xin chứng chỉ ACM ở `ap-southeast-1`, nhưng không chọn được chứng chỉ đó trong cấu hình CloudFront. Nguyên nhân là gì?

- A. Chứng chỉ chưa được xác minh bằng email.
- B. CloudFront chỉ dùng chứng chỉ ACM ở `us-east-1`.
- C. CloudFront không hỗ trợ chứng chỉ ACM.
- D. Cần import chứng chỉ vào IAM.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Cần xin lại chứng chỉ ở `us-east-1`. Với ALB thì ngược lại: chứng chỉ phải nằm cùng region với ALB.
</details>

**Câu 2.** Đội vận hành thấy một chứng chỉ trên ALB sắp hết hạn, dù họ dùng ACM. Kiểm tra thì phát hiện chứng chỉ được mua ở một CA bên ngoài rồi import vào ACM. Cách xử lý lâu dài và ít công nhất là gì?

- A. Bật tự gia hạn cho chứng chỉ import.
- B. Thay bằng chứng chỉ ACM public xác minh qua DNS, để ACM tự gia hạn.
- C. Đổi sang xác minh email.
- D. Viết một Lambda tải chứng chỉ mới về mỗi năm.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Chứng chỉ import không tự gia hạn được, nên A sai. C sai vì việc xác minh chỉ áp dụng cho chứng chỉ do ACM cấp, và xác minh email đã bị đánh dấu deprecated. D chạy được nhưng tốn công hơn nhiều.
</details>

**Câu 3.** Sau khi thêm listener HTTPS:443 với chứng chỉ hợp lệ vào ALB, mọi request HTTPS đều bị timeout, còn HTTP vẫn chạy bình thường. Nguyên nhân khả dĩ nhất là gì?

- A. Chứng chỉ chưa có SAN.
- B. Security Group của ALB chưa mở cổng 443.
- C. Máy phía sau chưa cài chứng chỉ.
- D. TTL của bản ghi DNS quá cao.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đúng như lab mục 4.2: Security Group lặng lẽ bỏ gói tin tới cổng 443 nên client phải chờ tới timeout. Nếu là A thì lỗi sẽ là "certificate name mismatch", không phải timeout. C sai vì ALB giải mã TLS, máy phía sau vẫn chạy HTTP. D không liên quan, vì HTTP vẫn vào được cùng IP đó.
</details>

**Câu 4.** Công ty có ba ứng dụng `a.example.com`, `b.example.org` và `c.example.net`, muốn dùng chung một ALB với HTTPS. Cách nào đúng?

- A. Dùng ba ALB riêng, vì một listener chỉ có được một chứng chỉ.
- B. Một listener HTTPS, gắn thêm ba chứng chỉ để ALB chọn theo SNI; dùng listener rule theo host header để chuyển tới đúng target group.
- C. Một chứng chỉ wildcard `*.example.com` cho cả ba.
- D. Dùng NLB vì ALB không hỗ trợ SNI.

<details markdown="1">
<summary>Đáp án</summary>

**B.** ALB hỗ trợ nhiều chứng chỉ trên một listener nhờ SNI, còn rule theo host header đã học ở Bài 17. C sai vì wildcard chỉ phủ các tên dưới `example.com`, không phủ `.org` hay `.net`. A tốn tiền không cần thiết. D sai vì ALB có hỗ trợ SNI.
</details>

**Câu 5.** Sau khi đổi listener HTTP:80 của ALB thành redirect 301 sang HTTPS, app mobile báo lỗi "body trống" khi gửi `POST http://api.example.com/orders`. Cách sửa đúng là gì?

- A. Đổi redirect sang HTTP_302.
- B. Sửa app để gọi thẳng `https://api.example.com`.
- C. Bỏ redirect, để listener 80 forward như cũ.
- D. Tăng TTL của bản ghi DNS.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Khi gặp 301 hay 302, client thường bỏ body hay đổi POST thành GET (lab mục 5.5), và ALB không có mã 307/308 để giữ body. A vẫn gặp lỗi tương tự. C chạy được nhưng để dữ liệu đi không mã hoá. D không liên quan.
</details>

Với bài này, todo API đã có tên miền riêng, có thể chạy ở nhiều region và được bảo vệ bằng HTTPS. Bài sau mở **Phần 5: S3 và frontend**. Ta tạo bucket S3 đầu tiên, tìm hiểu object, key, storage class và versioning, rồi chuẩn bị chỗ chứa cho phần frontend của todo app.
