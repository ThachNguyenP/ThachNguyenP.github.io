---
layout: post
title:  "224. AWS cho backend developer (Bài 13: ACM – HTTPS miễn phí cho todo API)."
date:   2026-11-30 03:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ACM]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 13
---
[Bài trước]({{ site.baseurl }}/aws-services-part-31/) cho todo API một tên miền: <mark>http://todo.example.com</mark>. Chữ <mark>http</mark> đó nghĩa là mọi request, kể cả token đăng nhập sau này, đi qua Internet dưới dạng chữ thường. Bài này bật **HTTPS** bằng chứng chỉ của **AWS Certificate Manager** (ACM): xin chứng chỉ miễn phí, xác thực tên miền qua Route 53, gắn lên ALB, rồi chuyển mọi request HTTP sang HTTPS. Cuối bài là phần dọn toàn bộ những gì bài 10 tới 13 đã tạo.

> **Trong bài này**
> - Bạn sẽ làm được: xin chứng chỉ public cho <mark>todo.example.com</mark>, xác thực bằng DNS, thêm listener HTTPS:443 vào ALB, redirect HTTP sang HTTPS, kiểm tra chứng chỉ bằng <mark>curl</mark>, và dọn sạch đợt lab bài 10–13. Làm bằng console trước, rồi bằng CLI.
> - Lab: 25 phút, cộng 10 phút cho phần dọn. Chi phí: chứng chỉ public gắn vào ALB **miễn phí**; bạn chỉ trả cho ALB, máy và hosted zone đang chạy từ các bài trước.
> - Đề thi: SAA-C03 D1 (mã hoá dữ liệu khi truyền), DVA-C03 D2 (bảo mật ứng dụng), CLF-C02 D2.

#### Là gì và giải quyết vấn đề gì

Trên VPS, bạn xin chứng chỉ Let's Encrypt bằng certbot, đặt cron gia hạn, rồi một đêm cron hỏng và trình duyệt báo "không an toàn". **ACM** cấp và quản lý chứng chỉ TLS cho bạn:

- Chứng chỉ **public** do Amazon cấp, được mọi trình duyệt tin, **miễn phí** khi gắn vào dịch vụ tích hợp (ALB, CloudFront, API Gateway...).
- **Tự gia hạn** nếu bạn xác thực bằng DNS và chứng chỉ đang được dùng.
- **Khoá riêng không bao giờ rời AWS** (trừ loại exportable, xem dưới). Bạn không giữ file <mark>.pem</mark> nào, không có gì để lộ.

Với ALB, TLS **kết thúc tại ALB** (TLS termination): ALB giải mã, áp rule, rồi gửi HTTP thường tới máy trong VPC. App không cần biết gì về chứng chỉ.

![Sơ đồ: người dùng nói TLS với ALB; listener HTTPS:443 mang chứng chỉ ACM và security policy, listener HTTP:80 redirect sang HTTPS; ALB gửi HTTP tới máy trên cổng 8000; ACM xác thực tên miền qua bản ghi CNAME trong Route 53]({{ site.baseurl }}/assets/images/post_224/https-alb.svg)

#### Khái niệm cần nhớ

- **Public certificate**: cho một hoặc nhiều tên miền (tối đa 10 tên mặc định), có thể dùng ký tự đại diện <mark>*.example.com</mark> (chỉ khớp một cấp: <mark>api.example.com</mark>, không khớp <mark>v1.api.example.com</mark>, cũng không khớp <mark>example.com</mark>).
- **DNS validation**: ACM đưa một bản ghi <mark>CNAME</mark> dạng <mark>_xxx.todo.example.com</mark>; bạn tạo nó trong DNS để chứng minh quyền kiểm soát tên miền. Hosted zone ở Route 53 thì một nút bấm là xong. **Giữ bản ghi này mãi**: ACM dùng nó mỗi lần gia hạn. Với cùng tài khoản và cùng tên miền, bản ghi CNAME luôn giống nhau, nên xin lại chứng chỉ thì xác thực gần như ngay lập tức.
- **Email validation**: console nay ghi rõ là <mark>deprecated</mark>. Dùng DNS.
- **Thời hạn**: chứng chỉ public hiện có hiệu lực khoảng **198 ngày** (chứng chỉ của lab: 7/12/2026 tới 23/6/2027). Ngành chứng chỉ đang rút ngắn thời hạn tối đa theo từng giai đoạn, và tự động gia hạn càng trở nên bắt buộc.
- **Managed renewal**: ACM tự gia hạn trước khi hết hạn nếu chứng chỉ **đang được dùng** (gắn vào ALB, CloudFront...) và bản ghi CNAME còn đúng. Trường <mark>RenewalEligibility</mark> cho biết điều đó: lab sẽ thấy nó đổi từ <mark>INELIGIBLE</mark> sang <mark>ELIGIBLE</mark> khi gắn chứng chỉ vào listener.
- **Theo Region**: chứng chỉ thuộc Region nơi bạn xin. ALB ở Singapore cần chứng chỉ ở Singapore. Riêng **CloudFront** luôn lấy chứng chỉ ở **us-east-1**.
- **Exportable public certificate**: tuỳ chọn **Allow export** lúc xin chứng chỉ cho phép xuất chứng chỉ kèm khoá riêng để cài lên Nginx trên EC2, container, máy on-premises. Theo console lúc viết bài, loại này không tính phí thêm, ACM chỉ tính phí lệnh export khi vượt hạn mức hằng tháng. Không bật nếu chỉ dùng cho ALB: khoá riêng không rời AWS là an toàn nhất.
- **Security policy** của listener HTTPS: bộ giao thức và cipher ALB chấp nhận. Mặc định hiện tại <mark>ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09</mark>: TLS 1.3 và 1.2 với cipher hạn chế, kèm trao đổi khoá chống máy tính lượng tử (PQ).
- **SNI**: một listener HTTPS gắn được nhiều chứng chỉ; ALB chọn chứng chỉ theo tên miền client gửi lên trong TLS handshake. Chứng chỉ **default** dùng khi client không gửi SNI.
- **Import certificate**: tự mang chứng chỉ của CA khác vào ACM (hoặc IAM). ACM **không** tự gia hạn loại này; bạn phải import lại trước khi hết hạn.
- **ACM Private CA**: CA riêng của bạn cho hệ thống nội bộ, mTLS giữa service. Tính phí theo tháng mỗi CA, khá đắt cho lab.

#### Khi nào dùng, khi nào không

| Tình huống | Chọn |
|---|---|
| HTTPS cho ALB, NLB (TLS listener), CloudFront, API Gateway | ACM public certificate, miễn phí |
| Cần file chứng chỉ và khoá để cài lên Nginx trên EC2, container, on-premises | ACM với **Allow export**, hoặc Let's Encrypt |
| Chứng chỉ của CA khác do khách hàng yêu cầu | Import vào ACM, tự lo gia hạn |
| Chứng chỉ cho service nội bộ, mTLS | ACM Private CA |
| Tên miền không kiểm soát được DNS | Không xin được bằng DNS validation; email validation đang bị loại bỏ dần |

Nếu traffic đi qua một dịch vụ AWS có tích hợp ACM, dùng ACM, đừng tự quản chứng chỉ.

#### Chi phí

Chứng chỉ public gắn vào dịch vụ tích hợp: **0 đồng**. Không tính phí theo số chứng chỉ, số tên miền, hay số lần gia hạn. Tính phí là ACM Private CA và chứng chỉ private, và lệnh export của chứng chỉ exportable khi vượt hạn mức. Listener HTTPS không làm tăng giá giờ của ALB; phần giải mã TLS tính vào LCU (lab không đáng kể). Xem [trang giá ACM](https://aws.amazon.com/certificate-manager/pricing/).

#### Lab: HTTPS cho todo.example.com

Cần có từ các bài trước: ALB <mark>todo-alb</mark> với <mark>todo-alb-sg</mark> đã mở cổng 443 (bài 10), target group <mark>todo-tg</mark> có máy khoẻ (bài 10–11), hosted zone và bản ghi alias <mark>todo.example.com</mark> (bài 12), các file <mark>~/aws-lab/alb/ids.env</mark>, <mark>~/aws-lab/dns/dns.env</mark>.

**Chỉ làm một cách**: một listener cổng 443 trên một ALB. Muốn làm cả hai thì sau cách 1 xoá listener HTTPS:443, đổi listener 80 về forward, xoá chứng chỉ, rồi làm cách 2.

##### Cách 1: Console

**Bước 1: xin chứng chỉ.** Gõ **Certificate Manager** vào ô tìm kiếm, kiểm tra Region là **Asia Pacific (Singapore)** (cùng Region với ALB) → **Request a certificate**. **Certificate type**: <mark>Request a public certificate</mark>. Hai lựa chọn kia: private certificate cần ACM Private CA; **Amazon N2 certificate** là loại mới cho xác thực ngoài trình duyệt như mTLS với đối tác.

![Request certificate: chọn Request a public certificate; Request a private certificate bị mờ vì không có private CA; Request an Amazon N2 certificate - new]({{ site.baseurl }}/assets/images/post_224/console-01-cert-type.jpg)

Bấm **Next**.

- **Fully qualified domain name**: <mark>todo.example.com</mark> (tên miền của bạn).
- **Allow export**: <mark>Disable export</mark>.

![Domain names: todo.example.com; Allow export: Disable export (chỉ dùng với dịch vụ AWS tích hợp) và Enable export]({{ site.baseurl }}/assets/images/post_224/console-02-domain-export.jpg)

- **Validation method**: <mark>DNS validation</mark>. **Key algorithm**: <mark>RSA 2048</mark>, tương thích rộng nhất. ECDSA cho khoá nhỏ hơn, handshake nhanh hơn, nhưng vài client cũ không hỗ trợ.
- **Tags**: **Add new tag**, <mark>Project</mark> = <mark>aws-lab</mark>.

![Validation method: DNS validation, Email validation - deprecated; key algorithm RSA 2048, ECDSA P 256, ECDSA P 384; Tags]({{ site.baseurl }}/assets/images/post_224/console-03-validation-key.jpg)

Bấm **Request**. Chứng chỉ ở trạng thái <mark>Pending validation</mark>, **In use** <mark>No</mark>, **Renewal eligibility** <mark>Ineligible</mark>, **Type** <mark>Amazon Issued</mark>.

![Successfully requested certificate: status Pending validation, In use No, Renewal eligibility Ineligible, Type Amazon Issued, key source AWS managed]({{ site.baseurl }}/assets/images/post_224/console-04-pending.jpg)

**Bước 2: xác thực bằng Route 53.** Kéo xuống **Domain validation**: tên miền <mark>todo.example.com</mark>, kiểu <mark>CNAME</mark>, cột **CNAME name** và **CNAME value** là bản ghi ACM cần thấy. Bấm **Create records in Route 53**.

![Domain validation: todo.example.com, Pending validation, kiểu CNAME, CNAME name bắt đầu bằng _71be...; nút Create records in Route 53 và Export to CSV]({{ site.baseurl }}/assets/images/post_224/console-05-domain-validation.jpg)

ACM tìm thấy hosted zone của tên miền trong tài khoản (**Is domain in Route 53?** <mark>Yes</mark>). Bấm **Create records**.

![Create DNS records in Amazon Route 53: todo.example.com, Pending validation, Is domain in Route 53 Yes; nút Create records]({{ site.baseurl }}/assets/images/post_224/console-06-create-records.jpg)

Nếu DNS của bạn ở nơi khác, tự tạo bản ghi CNAME với đúng name và value đó ở nhà cung cấp DNS. Lần chạy của tác giả, chứng chỉ chuyển <mark>Issued</mark> **28 giây** sau khi tạo bản ghi:

![Certificate status Issued, In use No, Renewal eligibility Ineligible; details: ARN, domain todo.example.com, RSA 2048, SHA-256 with RSA, export option Disabled]({{ site.baseurl }}/assets/images/post_224/console-07-issued.jpg)

**Renewal eligibility** vẫn <mark>Ineligible</mark>: chứng chỉ chưa gắn vào đâu nên ACM chưa coi là cần gia hạn.

**Bước 3: listener HTTPS trên ALB.** EC2 console → **Load Balancers** → <mark>todo-alb</mark> → tab **Listeners and rules** → **Add listener**.

- **Protocol**: <mark>HTTPS</mark>, **Port** <mark>443</mark>.
- **Pre-routing action**: <mark>No pre-routing action</mark>. Hai lựa chọn kia chỉ có trên HTTPS: **Authenticate user** (đăng nhập qua OIDC hoặc Cognito trước khi request tới app) và **Validate token** (kiểm tra JWT client gửi lên).
- **Routing action**: <mark>Forward to target groups</mark> → <mark>todo-tg</mark>.

![Add listener: HTTPS:443, pre-routing action No pre-routing action, Authenticate user, Validate token]({{ site.baseurl }}/assets/images/post_224/console-08-https-listener.jpg)

- **Secure listener settings**: **Security policy** để mặc định <mark>ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09 (Recommended)</mark>. **Default SSL/TLS server certificate**: **Certificate source** <mark>From ACM</mark>, chọn <mark>todo.example.com</mark>. Không bật **Mutual authentication (mTLS)**.

![Secure listener settings: security policy ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09 (Recommended), certificate source From ACM, chứng chỉ todo.example.com]({{ site.baseurl }}/assets/images/post_224/console-09-listener-cert.jpg)

Thêm tag <mark>Project</mark> = <mark>aws-lab</mark>, bấm **Add**. ALB giờ có hai listener, cả hai cùng forward tới <mark>todo-tg</mark>:

![Listeners and rules (2): HTTPS:443 forward tới todo-tg với security policy, HTTP:80 forward tới todo-tg]({{ site.baseurl }}/assets/images/post_224/console-10-two-listeners.jpg)

Thử ngay (thay <mark>example.com</mark> bằng tên miền của bạn):

```bash
curl -s -i https://todo.example.com/health | head -1
curl -sv https://todo.example.com/health -o /dev/null 2>&1 | \
  grep -E "SSL connection|ALPN: server|subject:|start date|expire date|issuer:"
```

```
HTTP/2 200
* SSL connection using TLSv1.3 / AEAD-AES128-GCM-SHA256 / [blank] / UNDEF
* ALPN: server accepted h2
*  subject: CN=todo.example.com
*  start date: Dec  7 12:07:54 2026 GMT
*  expire date: Jun 23 13:07:54 2027 GMT
*  issuer: C=US; O=Amazon; CN=Amazon RSA 2048 S24
```

- **TLS 1.3**, và ALB nói **HTTP/2** với client (<mark>ALPN: server accepted h2</mark>) dù app chỉ biết HTTP/1.1: ALB chuyển đổi giữa hai bên.
- Chứng chỉ cho đúng <mark>todo.example.com</mark>, do CA của Amazon cấp, hiệu lực tới tháng 6 năm sau.
- Nếu ngay sau khi thêm listener curl báo <mark>Connection refused</mark> ở cổng 443, đợi vài giây: listener mới cần một chút thời gian để có hiệu lực trên mọi node của ALB. Lần chạy của tác giả mất khoảng nửa phút.

**Bước 4: chuyển HTTP sang HTTPS.** Trong **Listeners and rules**, chọn <mark>HTTP:80</mark> → **Manage listener** → **Edit listener**. **Routing action**: <mark>Redirect to URL</mark>, **URI parts**, **Protocol** <mark>HTTPS</mark>, **Port** <mark>443</mark>, **Status code** <mark>301 - Permanently moved</mark>. Không tick **Custom host, path, query**: host, đường dẫn và query giữ nguyên như request gốc.

![Edit listener HTTP:80: Redirect to URL, URI parts, protocol HTTPS, port 443, status code 301 - Permanently moved]({{ site.baseurl }}/assets/images/post_224/console-11-redirect.jpg)

Bấm **Save changes**, rồi sang **Bước chung**.

##### Cách 2: CLI

**Bước 1: xin chứng chỉ và lấy bản ghi xác thực.**

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/alb/ids.env
source ~/aws-lab/dns/dns.env
CERT_ARN=$(aws acm request-certificate --domain-name todo.$DOMAIN \
  --validation-method DNS --key-algorithm RSA_2048 \
  --tags Key=Project,Value=aws-lab \
  --query CertificateArn --output text)
echo $CERT_ARN
sleep 10
aws acm describe-certificate --certificate-arn $CERT_ARN \
  --query "Certificate.[Status,DomainValidationOptions[0].ResourceRecord.[Name,Type,Value]]" --output json
```

```
arn:aws:acm:ap-southeast-1:111122223333:certificate/0abc1234-def5-6789-0abc-1234def56789
[
    "PENDING_VALIDATION",
    [
        "_0abc1234def567890abc1234def56789.todo.example.com.",
        "CNAME",
        "_0123456789abcdef0123456789abcdef.xxxxxxxxxx.acm-validations.aws."
    ]
]
```

<mark>sleep 10</mark>: ngay sau <mark>request-certificate</mark>, ACM cần vài giây mới sinh xong bản ghi xác thực; hỏi sớm quá thì trường <mark>ResourceRecord</mark> còn trống.

**Bước 2: tạo bản ghi CNAME, chờ chứng chỉ được cấp.**

```bash
read RR_NAME RR_VALUE <<< $(aws acm describe-certificate --certificate-arn $CERT_ARN \
  --query "Certificate.DomainValidationOptions[0].ResourceRecord.[Name,Value]" --output text)
aws route53 change-resource-record-sets --hosted-zone-id $ZONE_ID --change-batch "{
  \"Changes\": [{\"Action\": \"UPSERT\", \"ResourceRecordSet\": {
    \"Name\": \"$RR_NAME\", \"Type\": \"CNAME\", \"TTL\": 300,
    \"ResourceRecords\": [{\"Value\": \"$RR_VALUE\"}]}}]}" \
  --query "ChangeInfo.Status" --output text
date -u +%T
aws acm wait certificate-validated --certificate-arn $CERT_ARN
date -u +%T
aws acm describe-certificate --certificate-arn $CERT_ARN \
  --query "Certificate.[Status,NotBefore,NotAfter]" --output text
```

```
PENDING
13:12:11
13:13:12
ISSUED	2026-12-07T19:12:20+07:00	2027-06-23T20:12:20+07:00
```

Chứng chỉ được cấp, hiệu lực **198 ngày**. Lệnh <mark>wait</mark> hỏi lại mỗi phút một lần nên thường mất tròn một phút dù ACM có thể đã cấp sớm hơn. <mark>UPSERT</mark> giúp lệnh chạy lại được: tác giả đã làm cách console trước, bản ghi CNAME đã có sẵn với đúng giá trị đó (cùng tài khoản, cùng tên miền thì giống nhau), nên UPSERT chỉ ghi đè chính nó.

**Bước 3: listener HTTPS và redirect.**

```bash
aws elbv2 create-listener --load-balancer-arn $ALB_ARN \
  --protocol HTTPS --port 443 \
  --certificates CertificateArn=$CERT_ARN \
  --ssl-policy ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09 \
  --default-actions Type=forward,TargetGroupArn=$TG_ARN \
  --tags Key=Project,Value=aws-lab \
  --query "Listeners[0].ListenerArn" --output text
L80=$(aws elbv2 describe-listeners --load-balancer-arn $ALB_ARN \
  --query "Listeners[?Port==\`80\`].ListenerArn" --output text)
aws elbv2 modify-listener --listener-arn $L80 \
  --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}' \
  --query "Listeners[0].DefaultActions[0].RedirectConfig" --output json
```

```
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-alb/0abc1234def56789/0abc1234def5678b
{
    "Protocol": "HTTPS",
    "Port": "443",
    "Host": "#{host}",
    "Path": "/#{path}",
    "Query": "#{query}",
    "StatusCode": "HTTP_301"
}
```

Bạn chỉ khai giao thức, cổng và mã; ALB tự điền phần còn lại bằng biến <mark>#{host}</mark>, <mark>#{path}</mark>, <mark>#{query}</mark>, nghĩa là giữ nguyên như request gốc. Đây đúng là những gì ô **Custom host, path, query** bỏ trống ở cách 1 làm.

##### Bước chung cho cả hai cách: kiểm tra HTTPS và redirect

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/alb/ids.env
source ~/aws-lab/dns/dns.env
curl -s -i http://todo.$DOMAIN/todos | grep -iE "^HTTP|^location"
curl -s -i https://todo.$DOMAIN/health | head -1
curl -s -X POST https://todo.$DOMAIN/todos -d '{"title": "Gọi API qua HTTPS"}'; echo
CERT_ARN=$(aws acm list-certificates --query "CertificateSummaryList[?DomainName=='todo.$DOMAIN'].CertificateArn" --output text)
aws acm describe-certificate --certificate-arn $CERT_ARN \
  --query "Certificate.[Status,RenewalEligibility,length(InUseBy)]" --output text
aws elbv2 describe-listeners --load-balancer-arn $ALB_ARN \
  --query "Listeners[].[Port,Protocol,SslPolicy,DefaultActions[0].Type]" --output table
```

```
HTTP/1.1 301 Moved Permanently
Location: https://todo.example.com:443/todos
HTTP/2 200
{"id": 2, "title": "Gọi API qua HTTPS", "created_at": 1796649326}
ISSUED	ELIGIBLE	1
----------------------------------------------------------------------------
|                             DescribeListeners                            |
+-----+--------+----------------------------------------------+------------+
|  443|  HTTPS |  ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09  |  forward   |
|  80 |  HTTP  |  None                                        |  redirect  |
+-----+--------+----------------------------------------------+------------+
```

- Gọi <mark>http://</mark> nhận <mark>301</mark> kèm <mark>Location</mark> trỏ sang <mark>https://</mark>, cùng host và đường dẫn. Trình duyệt tự đi theo; <mark>curl</mark> cần <mark>-L</mark>.
- Gọi <mark>https://</mark> thẳng: <mark>HTTP/2 200</mark>, POST thành công (id 2 vì máy này đã có một todo từ bài 12).
- **Renewal eligibility** giờ là <mark>ELIGIBLE</mark> và chứng chỉ được 1 tài nguyên dùng (listener 443): từ đây ACM sẽ tự gia hạn, miễn bản ghi CNAME còn đó.
- Listener 80 không còn forward nữa, chỉ redirect. Nếu ngay sau khi lưu mà vẫn nhận <mark>200</mark> qua HTTP, đợi vài giây như với listener 443.

Một lưu ý cho API: client gửi <mark>POST</mark> tới <mark>http://</mark> sẽ nhận 301, và theo chuẩn HTTP, client đi theo 301 thường **đổi POST thành GET** và bỏ body. ALB chỉ hỗ trợ mã 301 và 302 cho redirect. Vì vậy redirect là cho trình duyệt; client của API phải gọi thẳng <mark>https://</mark>.

#### Dọn tài nguyên: toàn bộ đợt bài 10–13

Đến đây đợt lab mạng đã xong: todo API chạy trên Auto Scaling group trong private subnet, sau ALB, có tên miền và HTTPS. Bài 14 bắt đầu phần lưu trữ với S3 và không cần những thứ này, nên **xoá hết**. ALB, máy và hosted zone đều tính tiền.

Thứ tự đi ngược chiều phụ thuộc: ASG (nó tạo máy và đăng ký vào target group) → máy còn sót → ALB (xoá kèm listener) → target group → chứng chỉ (chỉ xoá được khi không listener nào dùng) → bản ghi DNS và hosted zone → Security Group → VPC.

Trên console:

1. **EC2** → **Auto Scaling Groups** → chọn <mark>todo-asg</mark> → **Actions** → **Delete**, gõ <mark>delete</mark>. Đợi nhóm biến mất (máy của nó bị terminate theo). Rồi **Launch Templates** → <mark>todo-lt</mark> → **Actions** → **Delete template**.
2. **Instances**: nếu còn máy <mark>todo-app</mark> tạo tay ở bài 10, terminate chúng.
3. **Load Balancers** → <mark>todo-alb</mark> → **Actions** → **Delete load balancer**, gõ <mark>confirm</mark>. Rồi **Target Groups** → <mark>todo-tg</mark> → **Actions** → **Delete**. Nếu báo đang được dùng, đợi vài giây rồi xoá lại.
4. **Certificate Manager** → chọn chứng chỉ <mark>todo.example.com</mark> → **Delete**.
5. **Route 53** → **Hosted zones** → zone của bạn → chọn bản ghi <mark>todo</mark> (A) và bản ghi CNAME <mark>_xxx.todo</mark> → **Delete records** → quay lại danh sách zone → chọn zone → **Delete**, gõ <mark>delete</mark>. Đọc phần "Giữ hay xoá hosted zone?" ở bài 12 trước khi xoá.
6. **VPC** → **Your VPCs** → <mark>todo-vpc</mark> → **Actions** → **Delete VPC**: xoá kèm subnet, route table, Internet Gateway, endpoint và các Security Group của VPC. Nếu báo còn network interface, đợi một hai phút cho ALB nhả hết rồi thử lại.

Bằng CLI, một khối lệnh làm hết. Nó tra mọi thứ theo tên, bỏ qua phần không tồn tại, nên chạy lại bao nhiêu lần cũng được và dùng được dù bạn dừng ở bài 10, 11 hay 12:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/vpc/ids.env
[ -f ~/aws-lab/dns/dns.env ] && source ~/aws-lab/dns/dns.env
# thử lại tối đa 20 lần, mỗi lần cách 10 giây (cho việc phải chờ tài nguyên khác nhả ra)
retry() { for n in $(seq 20); do "$@" 2>/dev/null && return 0; sleep 10; done; echo "Chưa xoá được: $*"; return 1; }

# 1. Auto Scaling group (--force-delete terminate luôn máy của nhóm), rồi launch template
if [ "$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
    --query 'length(AutoScalingGroups)')" != "0" ]; then
  aws autoscaling delete-auto-scaling-group --auto-scaling-group-name todo-asg --force-delete
  until [ "$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names todo-asg \
      --query 'length(AutoScalingGroups)')" = "0" ]; do sleep 15; done
fi
aws ec2 delete-launch-template --launch-template-name todo-lt \
  --query LaunchTemplate.LaunchTemplateName --output text 2>/dev/null

# 2. Máy còn sót (hai máy tạo tay ở bài 10, nếu chưa xoá)
IDS=$(aws ec2 describe-instances --filters Name=tag:Project,Values=aws-lab \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query "Reservations[].Instances[].InstanceId" --output text)
if [ -n "$IDS" ]; then
  aws ec2 terminate-instances --instance-ids $IDS --query "TerminatingInstances[].InstanceId" --output text
  aws ec2 wait instance-terminated --instance-ids $IDS
fi

# 3. ALB (xoá kèm listener), rồi target group
ALB_ARN=$(aws elbv2 describe-load-balancers --names todo-alb \
  --query "LoadBalancers[0].LoadBalancerArn" --output text 2>/dev/null)
if [ -n "$ALB_ARN" ]; then
  aws elbv2 delete-load-balancer --load-balancer-arn $ALB_ARN
  aws elbv2 wait load-balancers-deleted --load-balancer-arns $ALB_ARN
fi
TG_ARN=$(aws elbv2 describe-target-groups --names todo-tg \
  --query "TargetGroups[0].TargetGroupArn" --output text 2>/dev/null)
[ -n "$TG_ARN" ] && retry aws elbv2 delete-target-group --target-group-arn $TG_ARN

# 4. Chứng chỉ (xoá được khi không còn listener nào dùng)
if [ -n "$DOMAIN" ]; then
  for c in $(aws acm list-certificates \
      --query "CertificateSummaryList[?DomainName=='todo.$DOMAIN'].CertificateArn" --output text); do
    retry aws acm delete-certificate --certificate-arn $c
  done
fi

# 5. Route 53: xoá mọi bản ghi trừ NS và SOA, rồi xoá hosted zone
if [ -n "$ZONE_ID" ] && aws route53 get-hosted-zone --id $ZONE_ID >/dev/null 2>&1; then
  cd ~/aws-lab/dns
  aws route53 list-resource-record-sets --hosted-zone-id $ZONE_ID \
    --query "ResourceRecordSets[?Type!='NS' && Type!='SOA']" --output json |
  python3 -c 'import json, sys; print(json.dumps({"Changes": [{"Action": "DELETE", "ResourceRecordSet": r} for r in json.load(sys.stdin)]}))' > delete-records.json
  grep -o '"Name": "[^"]*", "Type": "[A-Z]*"' delete-records.json
  grep -q ResourceRecordSet delete-records.json && aws route53 change-resource-record-sets --hosted-zone-id $ZONE_ID \
    --change-batch file://delete-records.json --query ChangeInfo.Status --output text
  aws route53 delete-hosted-zone --id $ZONE_ID --query ChangeInfo.Status --output text
fi

# 6. Security Group: db tham chiếu app, app tham chiếu alb. Card mạng của ALB nhả ra chậm nên có thử lại.
for name in todo-db-sg todo-app-sg todo-alb-sg; do
  SG=$(aws ec2 describe-security-groups --filters Name=vpc-id,Values=$VPC_ID Name=group-name,Values=$name \
    --query "SecurityGroups[0].GroupId" --output text)
  [ "$SG" != "None" ] && retry aws ec2 delete-security-group --group-id $SG --query Return
done

# 7. VPC: endpoint, subnet, route table, Internet Gateway, rồi VPC (giống cuối bài 9)
if [ "$(aws ec2 describe-vpcs --filters Name=vpc-id,Values=$VPC_ID --query 'length(Vpcs)')" = "1" ]; then
  for ep in $(aws ec2 describe-vpc-endpoints --filters Name=vpc-id,Values=$VPC_ID \
      --query "VpcEndpoints[].VpcEndpointId" --output text); do
    aws ec2 delete-vpc-endpoints --vpc-endpoint-ids $ep --query "Unsuccessful" --output text
  done
  for s in $(aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC_ID --query "Subnets[].SubnetId" --output text); do
    aws ec2 delete-subnet --subnet-id $s
  done
  for rt in $(aws ec2 describe-route-tables --filters Name=vpc-id,Values=$VPC_ID \
      --query "RouteTables[?Associations[0].Main!=\`true\`].RouteTableId" --output text); do
    aws ec2 delete-route-table --route-table-id $rt
  done
  for igw in $(aws ec2 describe-internet-gateways --filters Name=attachment.vpc-id,Values=$VPC_ID \
      --query "InternetGateways[].InternetGatewayId" --output text); do
    aws ec2 detach-internet-gateway --internet-gateway-id $igw --vpc-id $VPC_ID
    aws ec2 delete-internet-gateway --internet-gateway-id $igw
  done
  retry aws ec2 delete-vpc --vpc-id $VPC_ID
fi
```

```
todo-lt
"Name": "todo.example.com.", "Type": "A"
"Name": "_0abc1234def567890abc1234def56789.todo.example.com.", "Type": "CNAME"
PENDING
PENDING
true
true
true
```

Output lần chạy của tác giả: tên launch template vừa xoá, hai bản ghi DNS bị xoá (alias và CNAME xác thực), hai <mark>PENDING</mark> là lệnh xoá bản ghi và lệnh xoá zone, ba <mark>true</mark> là ba Security Group. Các lệnh còn lại thành công thì im lặng. Nếu còn máy tạo tay, bước 2 in thêm ID của chúng. Cả khối chạy khoảng một tới vài phút, phần lâu nhất là chờ ASG xoá máy và ALB nhả network interface.

Hai lỗi tác giả gặp khi viết khối này, và lý do có hàm <mark>retry</mark>:

- Xoá target group ngay sau khi ALB biến mất báo <mark>ResourceInUse</mark>: listener chưa được dọn hẳn. Thử lại sau 10–20 giây là được.
- Xoá chứng chỉ ngay sau khi xoá listener báo <mark>ResourceInUseException</mark>: ACM chưa cập nhật trạng thái "đang được dùng". Cũng chỉ cần chờ.

**Kiểm tra đã sạch:**

```bash
aws autoscaling describe-auto-scaling-groups --query "AutoScalingGroups[].AutoScalingGroupName" --output text
aws ec2 describe-instances --filters Name=tag:Project,Values=aws-lab \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query "Reservations[].Instances[].InstanceId" --output text
aws elbv2 describe-load-balancers --query "LoadBalancers[].LoadBalancerName" --output text
aws elbv2 describe-target-groups --query "TargetGroups[].TargetGroupName" --output text
aws acm list-certificates --query "CertificateSummaryList[].DomainName" --output text
aws route53 list-hosted-zones --query "HostedZones[].Name" --output text
aws ec2 describe-vpcs --filters Name=tag:Project,Values=aws-lab --query "Vpcs[].VpcId" --output text
aws ec2 describe-volumes --filters Name=tag:Project,Values=aws-lab --query "Volumes[].VolumeId" --output text
```

Không lệnh nào in gì là sạch. Alarm của target tracking tự mất cùng ASG. Nếu bạn giữ hosted zone (theo phần cân nhắc ở bài 12), lệnh <mark>list-hosted-zones</mark> sẽ in tên miền của bạn; đó là chủ ý.

Tên miền vẫn thuộc về bạn ở nhà đăng ký, nhưng name server đang trỏ về một zone đã xoá nên tạm thời không phân giải. Khi cần dùng lại, tạo hosted zone mới và khai lại 4 name server mới.

#### Lỗi hay gặp

- **Chứng chỉ nằm mãi ở <mark>Pending validation</mark>**: bản ghi CNAME chưa có hoặc sai (tạo ở zone không được delegate, sai tên do nhà cung cấp DNS tự thêm tên miền vào cuối). Kiểm tra bằng <mark>dig +short CNAME _xxx.todo.example.com</mark>. Sau 72 giờ không xác thực được, yêu cầu hết hạn và phải xin lại.
- **ALB không thấy chứng chỉ trong danh sách**: chứng chỉ ở Region khác (thường là lỡ xin ở us-east-1), hoặc chưa <mark>Issued</mark>.
- **<mark>Connection refused</mark> ở cổng 443**: listener HTTPS chưa có, hoặc vừa tạo vài giây. **Treo rồi timeout** ở cổng 443: <mark>todo-alb-sg</mark> chưa mở 443.
- **Trình duyệt báo sai tên chứng chỉ**: chứng chỉ cho <mark>todo.example.com</mark> nhưng gọi <mark>example.com</mark> hoặc <mark>api.example.com</mark>. Thêm tên vào chứng chỉ (xin chứng chỉ mới, có thể nhiều tên) hoặc dùng wildcard.
- **Vòng redirect vô hạn**: app cũng tự redirect HTTP sang HTTPS, mà nó luôn nhận HTTP từ ALB. Cho app đọc header <mark>X-Forwarded-Proto</mark>, hoặc chỉ redirect ở ALB.
- **POST qua http:// mất body**: client đi theo 301 đổi POST thành GET. Gọi thẳng https://.
- **Xoá chứng chỉ báo đang được dùng**: gỡ khỏi listener (hoặc xoá ALB) trước, rồi đợi vài giây.

#### Lưu ý khi làm thật

- **Giữ bản ghi CNAME xác thực** vĩnh viễn. Dọn DNS mà xoá nó là chứng chỉ sẽ không gia hạn được, và vài tháng sau trang web chết với lỗi chứng chỉ hết hạn.
- Theo dõi metric <mark>DaysToExpiry</mark> của ACM (CloudWatch) và sự kiện gia hạn qua EventBridge, nhất là với chứng chỉ import.
- Chọn security policy mới nhất có thể; chỉ hạ xuống policy cho phép TLS cũ khi có client cũ bắt buộc phải hỗ trợ.
- Bật **HSTS** ở app (header <mark>Strict-Transport-Security</mark>) để trình duyệt luôn dùng HTTPS kể cả khi người dùng gõ http.
- Mã hoá đầu cuối (end-to-end) khi yêu cầu tuân thủ đòi hỏi: target group dùng HTTPS, máy có chứng chỉ riêng (tự ký cũng được, ALB không kiểm tra chứng chỉ của target).
- CloudFront: chứng chỉ ở **us-east-1**. ALB, API Gateway regional: cùng Region với tài nguyên.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| HTTPS cho ALB không tốn tiền chứng chỉ, tự gia hạn | ACM public certificate, DNS validation |
| Chứng chỉ ACM cho CloudFront | Phải tạo ở us-east-1 |
| Chứng chỉ của CA bên ngoài, sắp hết hạn | Import lại vào ACM (ACM không tự gia hạn chứng chỉ import) |
| Một ALB phục vụ nhiều tên miền với nhiều chứng chỉ | Nhiều chứng chỉ trên một listener HTTPS, chọn theo SNI |
| Giảm tải giải mã TLS cho máy EC2 | TLS termination ở ALB |
| Bắt buộc HTTPS cho mọi người dùng | Listener 80 redirect sang 443 (HTTP 301) |
| Mã hoá cả đoạn từ ALB tới EC2 | Target group dùng HTTPS |
| Chứng chỉ cho service nội bộ, mTLS giữa microservice | ACM Private CA |
| Chứng chỉ ACM không tự gia hạn dù xác thực DNS | Bản ghi CNAME đã bị xoá, hoặc chứng chỉ không được dùng ở đâu |
| Cần cài chứng chỉ public lên Nginx trên EC2 | ACM exportable certificate, hoặc CA khác |

#### Câu hỏi ôn tập

**1.** Một công ty dùng CloudFront trước một website, và xin chứng chỉ ACM ở ap-southeast-1 nơi đặt hạ tầng. Khi cấu hình CloudFront, chứng chỉ không xuất hiện. Vì sao?

- A. CloudFront không hỗ trợ ACM
- B. Chứng chỉ cho CloudFront phải được xin ở us-east-1
- C. Chứng chỉ chưa được export
- D. Phải dùng email validation

<details markdown="1">
<summary>Đáp án</summary>

**B.** CloudFront là dịch vụ toàn cầu và chỉ đọc chứng chỉ ACM ở us-east-1. Xin thêm một chứng chỉ ở đó (miễn phí).
</details>

**2.** Một chứng chỉ ACM xác thực bằng DNS đã hết hạn dù ACM hứa tự gia hạn. Nguyên nhân khả dĩ nhất?

- A. Chứng chỉ public của ACM không gia hạn được
- B. Bản ghi CNAME xác thực đã bị xoá khỏi DNS
- C. ALB dùng security policy cũ
- D. Chứng chỉ dùng RSA 2048

<details markdown="1">
<summary>Đáp án</summary>

**B.** Managed renewal cần bản ghi CNAME còn đúng và chứng chỉ đang được dùng. Ai đó "dọn" DNS xoá mất bản ghi là ACM không gia hạn được.
</details>

**3.** Một ALB phục vụ <mark>shop.example.com</mark> và <mark>shop.example.net</mark>, mỗi tên miền một chứng chỉ riêng. Cách đơn giản nhất?

- A. Hai ALB
- B. Một listener HTTPS gắn hai chứng chỉ, ALB chọn theo SNI
- C. Hai listener cùng cổng 443
- D. Chuyển sang NLB

<details markdown="1">
<summary>Đáp án</summary>

**B.** Listener HTTPS của ALB gắn được nhiều chứng chỉ và chọn đúng chứng chỉ theo SNI. Không thể có hai listener cùng cổng (C).
</details>

**4.** Bộ phận tuân thủ yêu cầu dữ liệu phải được mã hoá trên toàn bộ đường đi, kể cả đoạn từ load balancer tới máy EC2. Hiện ALB có listener HTTPS và target group HTTP. Cần đổi gì?

- A. Không cần đổi, ALB đã mã hoá
- B. Đổi target group sang HTTPS và cấu hình TLS trên máy
- C. Dùng security policy mới hơn
- D. Bật HSTS

<details markdown="1">
<summary>Đáp án</summary>

**B.** TLS kết thúc ở ALB; đoạn ALB tới máy đang là HTTP thường. Target group HTTPS mã hoá đoạn này. Security policy (C) và HSTS (D) chỉ liên quan đoạn client tới ALB.
</details>

**5.** Một đội muốn dùng chứng chỉ public cho phần mềm chạy trên máy on-premises, không đi qua dịch vụ nào của AWS, và không muốn tự quản CA. Lựa chọn nào trong ACM?

- A. Chứng chỉ public thường, export qua console
- B. Exportable public certificate (Allow export khi xin)
- C. ACM Private CA
- D. Import chứng chỉ vào ACM

<details markdown="1">
<summary>Đáp án</summary>

**B.** Chỉ chứng chỉ được xin với tuỳ chọn Allow export mới xuất được khoá riêng. Chứng chỉ thường (A) không bao giờ xuất được khoá. Private CA (C) cấp chứng chỉ không được trình duyệt công khai tin.
</details>

#### Tóm tắt

- ACM cấp chứng chỉ public miễn phí cho ALB, CloudFront, API Gateway; xác thực bằng bản ghi CNAME và tự gia hạn khi bản ghi còn và chứng chỉ đang được dùng.
- Chứng chỉ theo Region; CloudFront luôn dùng us-east-1.
- TLS kết thúc ở ALB: listener HTTPS:443 mang chứng chỉ và security policy, listener 80 redirect sang HTTPS; app phía sau vẫn nói HTTP.
- Muốn có file chứng chỉ và khoá thì dùng exportable certificate; chứng chỉ import thì tự lo gia hạn.
- Đợt lab bài 10–13 kết thúc bằng việc xoá hết: ASG, ALB, target group, chứng chỉ, bản ghi DNS, hosted zone, Security Group, VPC.
