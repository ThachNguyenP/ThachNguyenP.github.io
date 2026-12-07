---
layout: post
title:  "254. AWS cho backend developer (Bài 12: Route 53 – trỏ tên miền về ALB)."
date:   2026-11-30 08:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Route53]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 12
---
[Bài trước]({{ site.baseurl }}/aws-services-part-17/) cho todo API chạy trên một Auto Scaling group sau ALB. Người dùng vẫn phải gọi một cái tên khó nhớ kiểu <mark>todo-alb-1234567890.ap-southeast-1.elb.amazonaws.com</mark>. Bài này gắn cho nó một tên miền thật, <mark>todo.example.com</mark>, bằng **Route 53**, dịch vụ DNS của AWS. Đây cũng là bước chuẩn bị bắt buộc cho HTTPS ở bài 13: muốn có chứng chỉ thì phải chứng minh bạn sở hữu tên miền.

> **Trong bài này**
> - Bạn sẽ làm được: tạo public hosted zone, giao (delegate) tên miền của bạn cho Route 53 bằng cách đổi name server ở nhà đăng ký, tạo bản ghi **alias** trỏ <mark>todo.example.com</mark> về ALB, kiểm tra bằng <mark>dig</mark> và gọi todo API qua tên miền. Làm bằng console trước, rồi bằng CLI.
> - Lab: 20 phút, cộng thời gian chờ nhà đăng ký đổi name server (từ vài phút tới vài giờ). Chi phí: **một tên miền** (bạn tự mua, vài chục nghìn đồng tới vài trăm nghìn đồng cho năm đầu tuỳ đuôi), hosted zone **0,50 USD mỗi tháng**, nhưng **miễn phí nếu xoá trong 12 giờ** sau khi tạo. ALB và máy của bài 10–11 vẫn chạy.
> - Đề thi: SAA-C03 D2 (failover, health check), D3 (latency routing), CLF-C02 D3 (biết Route 53 làm gì), DVA-C03 D1.

#### Là gì và giải quyết vấn đề gì

Khi bạn gõ <mark>todo.example.com</mark>, máy bạn hỏi một **resolver** (của nhà mạng, hoặc 8.8.8.8). Resolver lần lượt hỏi máy chủ gốc, máy chủ của đuôi <mark>.com</mark>, rồi tới **máy chủ có thẩm quyền** (authoritative) của <mark>example.com</mark>, nơi giữ các bản ghi thật. Nhà đăng ký tên miền khai với máy chủ của đuôi <mark>.com</mark> rằng "<mark>example.com</mark> do các name server này trả lời". Đó là **delegation**.

**Route 53** là dịch vụ DNS của AWS, gồm ba phần:

1. **DNS có thẩm quyền**: lưu bản ghi của tên miền trong một **hosted zone** và trả lời truy vấn từ hàng trăm điểm trên thế giới. SLA 100%.
2. **Đăng ký tên miền** (Registered domains): mua tên miền ngay trong AWS.
3. **Health check và routing policy**: kiểm tra endpoint còn sống không, và trả lời khác nhau theo tỷ lệ, theo vùng, theo độ trễ.

Điểm mạnh nhất so với DNS của nhà đăng ký: nó **hiểu tài nguyên AWS**. Bản ghi alias trỏ thẳng vào ALB; IP của ALB đổi thì câu trả lời tự đổi theo, bạn không phải sửa gì.

![Sơ đồ tra todo.example.com: resolver hỏi máy chủ của đuôi .com để biết name server (bước đổi name server ở nhà đăng ký), hỏi Route 53 hosted zone, nhận IP hiện tại của ALB qua bản ghi alias]({{ site.baseurl }}/assets/images/post_254/dns-delegation.svg)

#### Khái niệm cần nhớ

- **Hosted zone**: chứa bản ghi của một tên miền. **Public hosted zone** trả lời cho cả Internet. **Private hosted zone** chỉ trả lời bên trong các VPC bạn gắn vào (tên nội bộ kiểu <mark>db.internal.example.com</mark>), cần VPC bật <mark>enableDnsHostnames</mark> và <mark>enableDnsSupport</mark>.
- **NS và SOA**: hai bản ghi Route 53 tự tạo trong mọi hosted zone. **NS** liệt kê 4 name server (dạng <mark>ns-596.awsdns-10.net</mark>, trải trên bốn đuôi <mark>.com</mark>, <mark>.net</mark>, <mark>.org</mark>, <mark>.co.uk</mark> để một đuôi gặp sự cố không làm sập DNS của bạn). Bốn name server này phải được khai ở nhà đăng ký. **Mỗi hosted zone mới nhận một bộ name server khác**.
- **Bản ghi thông dụng**: <mark>A</mark> (tên sang IPv4), <mark>AAAA</mark> (IPv6), <mark>CNAME</mark> (tên sang tên khác), <mark>MX</mark> (mail), <mark>TXT</mark> (xác minh, SPF, DKIM), <mark>CAA</mark> (CA nào được cấp chứng chỉ cho tên miền).
- **TTL**: số giây resolver được giữ câu trả lời trong cache. TTL cao giảm truy vấn (giảm tiền) nhưng đổi bản ghi lan chậm.
- **Alias record**: loại bản ghi riêng của Route 53, kiểu A hoặc AAAA, trỏ tới tài nguyên AWS (ALB, CloudFront, API Gateway, S3 website, VPC endpoint...) hoặc bản ghi khác cùng zone. So với CNAME:
  - dùng được ở **gốc tên miền** (<mark>example.com</mark>), nơi chuẩn DNS cấm CNAME;
  - truy vấn tới alias trỏ vào tài nguyên AWS **không tính tiền**;
  - Route 53 tự theo IP của đích; TTL do đích quyết định (ALB là 60 giây);
  - có **Evaluate target health**: đích không khoẻ thì Route 53 coi bản ghi không khoẻ (dùng cho failover).
- **Routing policy**: <mark>Simple</mark> (một câu trả lời), <mark>Weighted</mark> (chia tỷ lệ, ví dụ 90/10 khi thử phiên bản mới), <mark>Latency</mark> (Region có độ trễ thấp nhất tới người dùng), <mark>Failover</mark> (chính và dự phòng theo health check), <mark>Geolocation</mark> (theo quốc gia, châu lục của người dùng), <mark>Geoproximity</mark> (theo khoảng cách, có hệ số kéo), <mark>Multivalue answer</mark> (tới 8 IP khoẻ, ngẫu nhiên), <mark>IP-based</mark> (theo dải IP của người dùng).
- **Health check**: Route 53 gọi endpoint của bạn từ nhiều nơi trên thế giới; cũng có thể theo một CloudWatch alarm hoặc gộp nhiều health check khác.
- **Tier của hosted zone** (mới): <mark>Standard</mark> là hosted zone thường; <mark>Advanced</mark> thêm các lớp bảo vệ trước thay đổi rủi ro (kiểm tra trước khi xoá bản ghi hoặc delegation, lịch sử thay đổi 365 ngày) và tính thêm phí.
- **Route 53 Resolver**: DNS bên trong VPC (địa chỉ <mark>VPC CIDR + 2</mark>, ví dụ <mark>10.0.0.2</mark>). Resolver endpoint (inbound, outbound) nối DNS giữa VPC và mạng công ty.

#### Khi nào dùng, khi nào không

| Nhu cầu | Gợi ý |
|---|---|
| Trỏ tên miền tới ALB, CloudFront, API Gateway, kể cả gốc tên miền | Route 53 với alias |
| Chuyển dần traffic sang phiên bản mới | Weighted |
| Người dùng nhiều châu lục, muốn vào Region gần nhất | Latency |
| Site dự phòng ở Region khác khi Region chính chết | Failover + health check |
| Tên nội bộ trong VPC | Private hosted zone |
| Tên miền đang ổn ở nhà cung cấp DNS khác, chỉ trỏ vài bản ghi | Có thể giữ nguyên; dùng CNAME tới DNS name của ALB (không dùng được ở gốc tên miền) |

Bạn không bắt buộc mua tên miền ở AWS. Lab này mua ở một nhà đăng ký khác rồi trỏ name server về Route 53.

#### Chi phí

Theo AWS Price List API ngày viết bài:

- **Hosted zone**: 0,50 USD mỗi zone mỗi tháng cho 25 zone đầu, không chia theo ngày. Zone **xoá trong vòng 12 giờ sau khi tạo thì không tính tiền**: lab làm xong trong buổi và xoá thì miễn phí.
- **Truy vấn**: tính theo triệu truy vấn; truy vấn tới alias trỏ vào ALB, CloudFront, S3 website... **miễn phí**.
- **Health check**, tier Advanced, Resolver endpoint: tính riêng.
- **Tên miền**: tính theo năm, tuỳ đuôi. Mua qua Route 53 thì Route 53 tự tạo hosted zone và tự khai name server; mua ở nơi khác thường rẻ hơn năm đầu, nhưng bạn tự đổi name server.

Giá mới nhất ở [trang giá Route 53](https://aws.amazon.com/route53/pricing/).

#### Lab: todo.example.com trỏ về ALB

Cần có: ALB <mark>todo-alb</mark> của bài 10 (và ASG của bài 11) đang chạy, file <mark>~/aws-lab/alb/ids.env</mark>, và **một tên miền bạn sở hữu**. Trong bài, tên miền được viết là <mark>example.com</mark>; mọi chỗ bạn thay bằng tên miền của mình.

**Mua tên miền.** Chọn một trong hai:

- **Route 53**: console → **Route 53** → **Domains** → **Registered domains** → **Register domains**. AWS tự tạo hosted zone và khai name server; bỏ qua bước 1 và 2 bên dưới. Đắt hơn một chút và trả bằng thẻ trên tài khoản AWS.
- **Nhà đăng ký khác** (trong nước hoặc quốc tế): chọn đuôi rẻ cho năm đầu, không cần mua thêm dịch vụ đi kèm (email, website builder). Sau khi mua, tìm mục **đổi name server** (DNS server, nameserver) trong trang quản lý tên miền. Tác giả làm theo cách này.

Như các bài trước, **chỉ tạo một hosted zone** cho tên miền (console hoặc CLI). Tạo hai zone cùng tên được, nhưng chỉ zone có name server được khai ở nhà đăng ký mới có hiệu lực; phần CLI sẽ cho bạn thấy điều đó.

##### Cách 1: Console

**Bước 1: tạo hosted zone.** Gõ **Route 53** vào ô tìm kiếm → **Hosted zones** → **Create hosted zone**.

- **Domain name**: <mark>example.com</mark> (tên miền gốc, không có <mark>todo.</mark>).
- **Description**: <mark>todo API lab</mark>. Ô này giúp phân biệt các zone cùng tên.
- **Type**: <mark>Public hosted zone</mark>.

![Create hosted zone: domain name example.com, description todo API lab, type Public hosted zone, tier Standard]({{ site.baseurl }}/assets/images/post_254/console-01-create-zone.jpg)

- **Tier**: <mark>Standard</mark>. <mark>Advanced</mark> thêm kiểm tra trước khi xoá bản ghi và delegation, lịch sử thay đổi 365 ngày, có phí.
- **Tags**: <mark>Project</mark> = <mark>aws-lab</mark>.

![Tier Standard và Advanced; tags Project aws-lab; nút Create hosted zone]({{ site.baseurl }}/assets/images/post_254/console-02-tier-tags.jpg)

Bấm **Create hosted zone**. Zone mới có sẵn hai bản ghi: **NS** với 4 name server và **SOA**.

![Hosted zone example.com, tier Standard, Public: hai bản ghi NS (4 name server awsdns) và SOA; các tab Records, Accelerated recovery, DNSSEC signing, Change guardrails, Change history, Record protections]({{ site.baseurl }}/assets/images/post_254/console-03-zone-default-records.jpg)

Các tab mới bên trên (Accelerated recovery, Change guardrails, Change history, Record protections) phục vụ vận hành DNS ở quy mô lớn; lab không dùng tới.

**Bước 2: khai name server ở nhà đăng ký.** Chép **4 giá trị** của bản ghi NS (của chính zone bạn vừa tạo, không phải ảnh trên). Vào trang quản lý tên miền ở nhà đăng ký → **đổi name server** → chọn dùng name server riêng, dán 4 giá trị (bỏ dấu chấm cuối nếu form không nhận) → lưu. Tên miền mới mua của tác giả nhận name server mới sau khoảng 15 phút; tên miền đang có name server cũ có thể cần tới vài giờ, vì resolver còn giữ bản cũ trong cache.

Kiểm tra từ laptop (bỏ qua nếu chưa có <mark>dig</mark>; trên Ubuntu cài gói <mark>dnsutils</mark>, macOS có sẵn):

```bash
dig +short NS example.com
```

```
ns-1384.awsdns-45.org.
ns-1815.awsdns-34.co.uk.
ns-388.awsdns-48.com.
ns-596.awsdns-10.net.
```

Bốn dòng trùng với bản ghi NS trong zone là delegation đã xong. Nếu ra name server cũ của nhà đăng ký, đợi thêm.

**Bước 3: bản ghi alias về ALB.** Trong zone, bấm **Create record**.

- **Record name**: <mark>todo</mark> (console tự ghép thành <mark>todo.example.com</mark>). **Record type**: <mark>A</mark>.
- Bật **Alias**. **Route traffic to**: mở danh sách để thấy các loại đích alias hỗ trợ, chọn <mark>Alias to Application and Classic Load Balancer</mark>.

![Danh sách đích của alias: bản ghi khác trong zone, API Gateway, App Runner, AppSync, CloudFront, Elastic Beanstalk, Application and Classic Load Balancer, Network Load Balancer, Global Accelerator, S3 website endpoint, VPC endpoint, VPC Lattice...]({{ site.baseurl }}/assets/images/post_254/console-04-alias-targets.jpg)

- **Region**: <mark>Asia Pacific (Singapore)</mark>. Ô cuối chọn ALB, giá trị có dạng <mark>dualstack.todo-alb-....elb.amazonaws.com</mark>. Bên dưới hiện **Alias hosted zone ID** <mark>Z1LMS91P8CMLE5</mark>: mã zone của mọi ALB ở Singapore, bạn đã thấy trên trang chi tiết ALB ở bài 10.
- **Routing policy**: <mark>Simple routing</mark>. **Evaluate target health**: <mark>Yes</mark>. Không tick **Enable record protection**.

![Create record: tên todo, kiểu A, Alias bật, Alias to Application and Classic Load Balancer, Singapore, dualstack.todo-alb..., alias hosted zone ID Z1LMS91P8CMLE5, Simple routing, Evaluate target health Yes]({{ site.baseurl }}/assets/images/post_254/console-05-alias-form.jpg)

Tiền tố <mark>dualstack.</mark> là tên trả lời cả IPv4 lẫn IPv6; ALB của lab chỉ có IPv4 nên chỉ có bản ghi A là đủ. Bấm **Create records**. Zone giờ có ba bản ghi:

![Records (3): NS, SOA và todo.example... kiểu A, Alias Yes, trỏ tới dualstack.todo-alb...]({{ site.baseurl }}/assets/images/post_254/console-06-records-alias.jpg)

Sang **Bước chung**.

##### Cách 2: CLI

**Bước 1: hosted zone.** <mark>--caller-reference</mark> là chuỗi duy nhất cho mỗi lần tạo: gọi lại lệnh với **cùng** chuỗi (ví dụ do mạng chập chờn) không tạo thêm zone.

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
DOMAIN=example.com   # thay bằng tên miền của bạn
aws route53 create-hosted-zone --name $DOMAIN \
  --caller-reference "todo-$(date +%s)" \
  --hosted-zone-config Comment="todo API lab" \
  --query "[HostedZone.Id,DelegationSet.NameServers]" --output text
aws route53 list-hosted-zones-by-name --dns-name $DOMAIN \
  --query "HostedZones[?Name=='$DOMAIN.'].[Id,Config.Comment,ResourceRecordSetCount]" --output table
```

Tác giả chạy lệnh này **sau khi** đã tạo zone bằng console, để bạn thấy chuyện gì xảy ra:

```
/hostedzone/Z0ABC1234DEF5678GHIJK
ns-215.awsdns-26.com	ns-1391.awsdns-45.org	ns-1666.awsdns-16.co.uk	ns-615.awsdns-12.net
------------------------------------------------------------
|                   ListHostedZonesByName                  |
+-------------------------------------+---------------+----+
|  /hostedzone/Z0ABC1234DEF5678ABCDE  |  todo API lab |  3 |
|  /hostedzone/Z0ABC1234DEF5678GHIJK  |  todo API lab |  2 |
+-------------------------------------+---------------+----+
```

AWS cho tạo **hai zone cùng tên**, và zone mới có **bộ name server khác hẳn**. Zone đầu (3 bản ghi, có alias) là zone mà nhà đăng ký đang trỏ tới; zone thứ hai không ai hỏi tới, sửa bản ghi trong đó không có tác dụng gì. Đây là lỗi thường gặp khi tạo lại zone: quên khai lại name server ở nhà đăng ký. Tác giả xoá zone thừa:

```bash
aws route53 delete-hosted-zone --id Z0ABC1234DEF5678GHIJK --query "ChangeInfo.Status" --output text
```

```
PENDING
```

Nếu bạn làm cách CLI từ đầu, chỉ có một zone: chép 4 name server lệnh <mark>create-hosted-zone</mark> in ra, khai ở nhà đăng ký như **Bước 2** của cách 1, rồi kiểm tra bằng <mark>dig +short NS</mark>.

**Bước 2: bản ghi alias.** Alias cần hai giá trị của ALB: DNS name và **canonical hosted zone ID**. Lấy từ <mark>describe-load-balancers</mark> thay vì chép tay:

```bash
source ~/aws-lab/alb/ids.env
mkdir -p ~/aws-lab/dns && cd ~/aws-lab/dns
ZONE_ID=$(aws route53 list-hosted-zones-by-name --dns-name $DOMAIN \
  --query "HostedZones[?Name=='$DOMAIN.'] | [0].Id" --output text | cut -d/ -f3)
read ALB_DNS ALB_ZONE <<< $(aws elbv2 describe-load-balancers --load-balancer-arns $ALB_ARN \
  --query "LoadBalancers[0].[DNSName,CanonicalHostedZoneId]" --output text)
echo $ZONE_ID $ALB_DNS $ALB_ZONE
cat > todo-record.json <<EOF
{
  "Comment": "todo API -> ALB",
  "Changes": [{
    "Action": "UPSERT",
    "ResourceRecordSet": {
      "Name": "todo.$DOMAIN",
      "Type": "A",
      "AliasTarget": {
        "HostedZoneId": "$ALB_ZONE",
        "DNSName": "dualstack.$ALB_DNS",
        "EvaluateTargetHealth": true
      }
    }
  }]
}
EOF
CHANGE_ID=$(aws route53 change-resource-record-sets --hosted-zone-id $ZONE_ID \
  --change-batch file://todo-record.json --query "ChangeInfo.Id" --output text)
echo $CHANGE_ID
aws route53 wait resource-record-sets-changed --id $CHANGE_ID
aws route53 get-change --id $CHANGE_ID --query "ChangeInfo.Status" --output text
aws route53 list-resource-record-sets --hosted-zone-id $ZONE_ID \
  --query "ResourceRecordSets[].[Name,Type,TTL,AliasTarget.DNSName]" --output table
```

```
Z0ABC1234DEF5678ABCDE todo-alb-1234567890.ap-southeast-1.elb.amazonaws.com Z1LMS91P8CMLE5
/change/C0ABC1234DEF5678
INSYNC
-------------------------------------------------------------------------------------------------------------
|                                          ListResourceRecordSets                                           |
+---------------------+-------+---------+-------------------------------------------------------------------+
|  example.com.       |  NS   |  172800 |  None                                                             |
|  example.com.       |  SOA  |  900    |  None                                                             |
|  todo.example.com.  |  A    |  None   |  dualstack.todo-alb-1234567890.ap-southeast-1.elb.amazonaws.com.  |
+---------------------+-------+---------+-------------------------------------------------------------------+
```

- <mark>"Action": "UPSERT"</mark>: tạo nếu chưa có, ghi đè nếu đã có. Chạy lại lệnh bao nhiêu lần cũng được. <mark>CREATE</mark> báo lỗi nếu bản ghi đã tồn tại; <mark>DELETE</mark> phải ghi đúng y nội dung bản ghi.
- <mark>HostedZoneId</mark> trong <mark>AliasTarget</mark> là zone của **ALB** (<mark>Z1LMS91P8CMLE5</mark>), không phải zone của bạn. Nhầm hai cái là lỗi phổ biến nhất khi viết alias bằng tay.
- Thay đổi ở trạng thái <mark>PENDING</mark> rồi <mark>INSYNC</mark> khi đã lan tới mọi name server của Route 53, thường dưới một phút. Lệnh <mark>wait</mark> chờ việc đó.
- Cột TTL của alias là <mark>None</mark>: TTL do đích quyết định.

##### Bước chung cho cả hai cách: gọi API qua tên miền

Lưu tên miền và zone ID cho bài 13 và phần dọn:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
DOMAIN=example.com   # thay bằng tên miền của bạn
mkdir -p ~/aws-lab/dns
ZONE_ID=$(aws route53 list-hosted-zones-by-name --dns-name $DOMAIN \
  --query "HostedZones[?Name=='$DOMAIN.'] | [0].Id" --output text | cut -d/ -f3)
printf 'DOMAIN=%s\nZONE_ID=%s\n' $DOMAIN $ZONE_ID > ~/aws-lab/dns/dns.env
cat ~/aws-lab/dns/dns.env
NS1=$(dig +short NS $DOMAIN | head -1)
dig +short todo.$DOMAIN @$NS1
dig todo.$DOMAIN @8.8.8.8 +noall +answer
```

```
DOMAIN=example.com
ZONE_ID=Z0ABC1234DEF5678ABCDE
18.140.46.166
175.41.138.230
todo.example.com.	60	IN	A	175.41.138.230
todo.example.com.	60	IN	A	18.140.46.166
```

- Hỏi thẳng một name server của Route 53 (<mark>@$NS1</mark>): nhận ngay hai IP, mỗi IP là một node của ALB ở một AZ.
- Hỏi qua resolver công cộng <mark>8.8.8.8</mark>: cùng hai IP, **TTL 60 giây** (TTL của ALB). Nếu chưa ra gì, delegation chưa xong hoặc resolver còn cache câu trả lời "không tồn tại" từ lần hỏi trước; đợi vài phút.

Gọi todo API bằng tên miền:

```bash
source ~/aws-lab/dns/dns.env
curl -s -i http://todo.$DOMAIN/health | head -1
curl -s -X POST http://todo.$DOMAIN/todos -d '{"title": "Gọi API qua tên miền"}'; echo
curl -s http://todo.$DOMAIN/todos; echo
```

```
HTTP/1.1 200 OK
{"id": 1, "title": "Gọi API qua tên miền", "created_at": 1796648706}
[{"id": 1, "title": "Gọi API qua tên miền", "created_at": 1796648706}]
```

Lần chạy của tác giả, GET rơi vào đúng máy vừa nhận POST; gọi vài lần nữa bạn sẽ thấy máy kia trả danh sách khác, như bài 10. Từ giờ, ALB có bị tạo lại, IP có đổi, người dùng vẫn gọi <mark>todo.example.com</mark>: bạn chỉ sửa đích của alias.

#### Dọn tài nguyên

**Làm tiếp bài 13 ngay**: giữ nguyên hosted zone và bản ghi; bài 13 dùng chúng để xin chứng chỉ.

**Dừng ở đây**: chạy khối **dọn toàn bộ đợt bài 10–13** ở cuối [bài 13]({{ site.baseurl }}/aws-services/). Nó xoá mọi bản ghi trừ NS và SOA, rồi xoá hosted zone. Trên console: mở zone → chọn bản ghi <mark>todo</mark> → **Delete record**, rồi quay lại **Hosted zones** → chọn zone → **Delete**. Route 53 không cho xoá zone còn bản ghi khác ngoài NS và SOA.

**Giữ hay xoá hosted zone?** Xoá trong 12 giờ đầu thì không mất đồng nào. Nhưng nếu bạn định học tiếp các bài sau với tên miền này (CloudFront ở bài 15, API Gateway ở bài 28), giữ zone tốn 0,50 USD mỗi tháng và đỡ việc: zone tạo lại sẽ có **bộ name server mới**, bạn phải vào nhà đăng ký khai lại và chờ delegation. Nếu xoá zone mà vẫn giữ tên miền, tên miền tạm thời không phân giải được cho tới khi bạn trỏ nó về đâu đó.

#### Lỗi hay gặp

- **<mark>dig</mark> qua 8.8.8.8 không ra gì, hỏi thẳng name server Route 53 thì ra**: delegation chưa xong (name server ở nhà đăng ký chưa đổi hoặc chưa lan). Kiểm tra bằng <mark>dig +short NS example.com</mark>.
- **Sửa bản ghi mà không có tác dụng**: đang sửa ở một zone không được delegate (hai zone cùng tên), hoặc resolver còn giữ câu trả lời cũ trong TTL.
- **Tạo CNAME ở gốc tên miền báo lỗi**: chuẩn DNS cấm CNAME ở apex. Dùng alias.
- **Alias không thấy ALB trong danh sách**: chọn sai Region, hoặc đang chọn kiểu bản ghi không phải A/AAAA.
- **Alias viết bằng CLI báo <mark>InvalidChangeBatch</mark>**: <mark>HostedZoneId</mark> của <mark>AliasTarget</mark> phải là canonical hosted zone ID của ALB, không phải zone của bạn.
- **Xoá hosted zone báo <mark>HostedZoneNotEmpty</mark>**: còn bản ghi ngoài NS và SOA, xoá chúng trước.
- **curl tên miền trả về 503 hay timeout, gọi DNS name của ALB cũng vậy**: lỗi ở ALB hoặc target, không phải DNS (xem lỗi hay gặp của bài 10).

#### Lưu ý khi làm thật

- Dùng alias cho mọi đích AWS: miễn phí truy vấn, dùng được ở gốc tên miền, tự theo IP.
- Hạ TTL xuống 60–300 giây **trước** ngày chuyển hệ thống vài ngày (để cache cũ hết hạn), chuyển xong mới nâng lại.
- Bản ghi NS và delegation là điểm chết của cả hệ thống: hạn chế quyền sửa (IAM), cân nhắc record protection hoặc tier Advanced cho zone quan trọng, bật **DNSSEC signing** nếu yêu cầu bảo mật cao.
- Đừng xoá bản ghi CNAME xác thực của ACM (bài 13): chứng chỉ sẽ không tự gia hạn được.
- Tên miền: bật tự gia hạn và khoá chuyển nhượng (transfer lock) ở nhà đăng ký. Tên miền hết hạn là cả hệ thống biến mất.
- Xoá hosted zone không còn dùng; mỗi zone mồ côi là 0,50 USD mỗi tháng.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Trỏ gốc tên miền (<mark>example.com</mark>) tới ALB hoặc CloudFront | Alias record (không dùng CNAME ở apex) |
| Giảm chi phí truy vấn DNS tới tài nguyên AWS | Alias (truy vấn alias miễn phí) |
| Chuyển 10% traffic sang phiên bản mới | Weighted routing |
| Người dùng toàn cầu, vào Region có độ trễ thấp nhất | Latency-based routing |
| Site chính chết thì chuyển sang site dự phòng | Failover routing + health check |
| Nội dung khác nhau theo quốc gia (luật, ngôn ngữ) | Geolocation routing |
| Trả nhiều IP khoẻ, client tự chọn | Multivalue answer routing |
| Tên miền nội bộ chỉ phân giải trong VPC | Private hosted zone |
| DNS giữa VPC và mạng on-premises | Route 53 Resolver inbound/outbound endpoint |
| Mua tên miền ở nhà khác, quản lý DNS ở Route 53 | Tạo public hosted zone, đổi NS ở nhà đăng ký |

#### Câu hỏi ôn tập

**1.** Một công ty muốn <mark>example.com</mark> (không có <mark>www</mark>) trỏ tới một ALB. Cách đúng?

- A. Bản ghi CNAME <mark>example.com</mark> trỏ tới DNS name của ALB
- B. Bản ghi A trỏ tới IP của ALB lấy bằng <mark>dig</mark>
- C. Bản ghi A alias trỏ tới ALB
- D. Bản ghi MX trỏ tới ALB

<details markdown="1">
<summary>Đáp án</summary>

**C.** CNAME không được phép ở gốc tên miền (A). IP của ALB thay đổi theo thời gian nên chép IP (B) sẽ hỏng. Alias dùng được ở apex và tự theo IP của ALB.
</details>

**2.** Một ứng dụng chạy ở hai Region: us-east-1 và ap-southeast-1. Người dùng ở châu Á phải vào Singapore, người ở Mỹ vào Virginia, dựa trên độ trễ mạng thực tế. Routing policy nào?

- A. Geolocation
- B. Latency
- C. Weighted
- D. Simple

<details markdown="1">
<summary>Đáp án</summary>

**B.** Latency routing chọn Region có độ trễ đo được thấp nhất tới người dùng. Geolocation (A) chọn theo vị trí địa lý khai báo, phù hợp khi cần theo quốc gia vì lý do luật hay ngôn ngữ, không theo độ trễ.
</details>

**3.** Đội vận hành tạo lại hosted zone cho tên miền sau khi lỡ xoá, nhập lại đúng mọi bản ghi, nhưng tên miền vẫn không phân giải. Nguyên nhân khả dĩ nhất?

- A. Bản ghi SOA sai
- B. Hosted zone mới có bộ name server khác; phải cập nhật NS ở nhà đăng ký
- C. Phải đợi 48 giờ để bản ghi A có hiệu lực
- D. Cần bật DNSSEC

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mỗi hosted zone mới nhận một bộ name server mới. Nhà đăng ký vẫn trỏ tới bộ cũ (của zone đã xoá). Lab đã cho thấy hai zone cùng tên có hai bộ name server khác nhau.
</details>

**4.** Một công ty muốn tự động chuyển người dùng sang trang tĩnh trên S3 khi ALB ở Region chính không còn target nào khoẻ. Cấu hình nào?

- A. Failover routing: bản ghi chính là alias tới ALB với Evaluate target health = Yes, bản ghi phụ là alias tới S3 website
- B. Weighted routing 50/50 giữa ALB và S3
- C. Multivalue answer với hai giá trị
- D. Simple routing với hai giá trị

<details markdown="1">
<summary>Đáp án</summary>

**A.** Failover routing trả bản ghi phụ khi bản ghi chính không khoẻ. Với alias tới ALB, Evaluate target health cho Route 53 biết ALB có còn target khoẻ không, không cần tạo health check riêng.
</details>

**5.** Các máy EC2 trong VPC cần gọi nhau bằng tên như <mark>api.internal.example.com</mark>, và tên này không được phân giải từ Internet. Dùng gì?

- A. Public hosted zone với bản ghi trỏ IP riêng
- B. Private hosted zone gắn với VPC
- C. File <mark>/etc/hosts</mark> trên từng máy
- D. Elastic IP

<details markdown="1">
<summary>Đáp án</summary>

**B.** Private hosted zone chỉ trả lời truy vấn từ các VPC được gắn. Public zone (A) để lộ cấu trúc mạng nội bộ ra Internet; <mark>/etc/hosts</mark> (C) không quản lý được khi máy thay đổi.
</details>

#### Tóm tắt

- Route 53 là DNS có thẩm quyền của AWS, kiêm đăng ký tên miền và health check.
- Hosted zone giữ bản ghi; tên miền có hiệu lực khi nhà đăng ký khai đúng 4 name server của zone. Zone mới, name server mới.
- Alias là cách trỏ tới ALB, CloudFront, S3 website: dùng được ở gốc tên miền, miễn phí truy vấn, tự theo IP của đích.
- Chọn routing policy theo nhu cầu: weighted để chia tỷ lệ, latency để vào Region gần nhất, failover để dự phòng.
- Hosted zone 0,50 USD mỗi tháng, miễn phí nếu xoá trong 12 giờ đầu.
