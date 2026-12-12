---
layout: post
title:  "243. AWS cho backend developer (Bài 20: Route 53 phần 1: hosted zone, NS, bản ghi A, CNAME, Alias, TTL)."
date:   2026-11-30 11:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Route 53, DNS, Hosted Zone, Alias, TTL, ALB, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 20
---
Tới cuối Bài 19, todo API đã chạy sau một ALB và tự thêm bớt máy theo tải. Có một chuyện vẫn còn khó chịu: muốn gọi API, ta phải gõ một cái tên dài như `todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com`. Không ai nhớ nổi tên này, không thể in nó lên tài liệu cho khách, và tệ hơn, mỗi lần xoá rồi tạo lại ALB thì con số ở giữa lại đổi, mọi client đang dùng tên cũ đều hỏng.

Cách giải quyết quen thuộc là dùng tên miền riêng: khách gọi `api.example.com`, còn tên đó trỏ tới đâu thì ta tự quản lý và đổi được bất cứ lúc nào. Trên AWS, dịch vụ lo việc này là **Route 53**. Trong bài này, ta sẽ đưa một tên miền thật về Route 53, tạo các bản ghi để `api.example.com` trỏ tới ALB, so sánh các loại bản ghi hay gặp, và tận mắt xem vì sao đổi một bản ghi DNS không có tác dụng ngay với mọi người.

> **Trong bài này**
> - **Bạn sẽ làm được:** hiểu một câu hỏi DNS đi qua những máy chủ nào trước khi tới Route 53; tạo một **public hosted zone**; khai báo name server ở nhà đăng ký để tên miền dùng Route 53; tạo bản ghi **A + Alias** trỏ tới ALB trên console; tạo bản ghi **CNAME**, **TXT** và **A** thường bằng CLI; hiểu vì sao tên miền gốc không dùng được CNAME nhưng dùng được Alias; đo tác dụng thật của **TTL**; và làm lại phần bản ghi bằng Terraform.
> - **Thời gian:** khoảng 45 phút làm lab, cộng thêm thời gian chờ nhà đăng ký cập nhật name server (thường vài phút, có khi vài giờ).
> - **Chi phí:** mỗi hosted zone tốn **0,50 USD/tháng** (nếu xoá trong 12 giờ đầu thì không bị tính). Câu hỏi DNS tới bản ghi Alias trỏ vào tài nguyên AWS được miễn phí. Bài dùng lại stack `infra/asg` của Bài 18–19 (ALB và 2 máy `t4g.micro`), tốn khoảng 0,057 USD mỗi giờ chạy, giống Bài 18.
> - **Cần có:** một tên miền thật mà bạn được quyền sửa name server, mua ở đâu cũng được.
> - **Đề thi SAA-C03:** thuộc D2 và D3. Đề hay hỏi nên dùng CNAME hay Alias, cách trỏ tên miền gốc vào ALB/CloudFront/S3, khi nào dùng public hay private hosted zone, và vì sao đã đổi bản ghi mà khách vẫn vào địa chỉ cũ.

> **Thuật ngữ trong bài**
> - **DNS**: hệ thống đổi một cái tên (như `api.example.com`) thành địa chỉ IP mà máy tính dùng để kết nối.
> - **Resolver**: máy chủ DNS mà máy của bạn hỏi đầu tiên, thường do nhà mạng cấp, hoặc các resolver công cộng như `1.1.1.1` (Cloudflare), `8.8.8.8` (Google). Resolver đi hỏi giúp bạn rồi nhớ câu trả lời một thời gian.
> - **Name server có thẩm quyền** (authoritative name server): máy chủ giữ bản ghi gốc của một tên miền, câu trả lời của nó là chuẩn. Với Route 53, đó là 4 name server gắn với hosted zone.
> - **Hosted zone**: có thể hiểu là "cuốn sổ" chứa mọi bản ghi của một tên miền trên Route 53. Zone **public** thì cả internet tra được; zone **private** thì chỉ máy trong các VPC bạn chọn mới tra được.
> - **Nhà đăng ký** (registrar): nơi bạn mua và gia hạn tên miền. Ở đây bạn cũng khai báo tên miền của mình dùng name server nào.
> - **Apex** (tên miền gốc): chính tên `example.com`, không có phần con như `www.` hay `api.` phía trước.
> - **Alias**: một kiểu bản ghi riêng của Route 53, dùng để trỏ một tên vào tài nguyên AWS (ALB, CloudFront, S3 website…). Khi có người hỏi, Route 53 tự tra IP hiện tại của tài nguyên đó và trả về như một bản ghi A bình thường.
> - **TTL** (time to live): số giây mà resolver được phép nhớ một câu trả lời trước khi phải hỏi lại.

#### 1. DNS chạy thế nào

Trước khi bấm nút nào trên Route 53, ta cần hình dung một câu hỏi DNS đi qua những đâu. Lý do: phần lớn lỗi khi làm tên miền ("tạo bản ghi rồi mà không chạy", "đổi rồi mà người dùng vẫn vào chỗ cũ") đều đến từ việc không biết câu hỏi đang bị kẹt ở chặng nào.

##### 1.1. Một câu hỏi DNS đi qua đâu

Giả sử bạn chạy `curl http://api.example.com/health`. Trước khi gửi request HTTP, máy bạn cần biết `api.example.com` là IP nào, nên nó hỏi resolver. Nếu resolver chưa từng nhớ câu trả lời, nó phải đi hỏi lần lượt từ trên xuống:

![Một câu hỏi DNS đi từ máy bạn tới resolver, root, máy chủ .com rồi Route 53]({{ site.baseurl }}/assets/images/post_243/dns-resolution.svg)

1. Máy bạn hỏi resolver: "`api.example.com` là IP nào?".
2. Resolver hỏi một **root server** (máy chủ gốc của DNS): "ai quản lý các tên đuôi `.com`?". Root không biết IP của `api.example.com`, nhưng chỉ cho resolver tới máy chủ của đuôi `.com`.
3. Resolver hỏi **máy chủ của đuôi `.com`**: "ai quản lý `example.com`?". Máy chủ này trả về danh sách **bản ghi NS**, tức các name server có thẩm quyền của `example.com`. Danh sách này chính là thứ bạn khai báo ở nhà đăng ký.
4. Resolver hỏi một **name server của Route 53**: "bản ghi A của `api.example.com` là gì?". Lần này mới có câu trả lời thật: địa chỉ IP, kèm TTL.
5. Resolver trả IP cho máy bạn, đồng thời **nhớ câu trả lời trong TTL giây**. Trong khoảng thời gian đó, ai hỏi lại cùng câu này thì resolver trả ngay từ bộ nhớ, không đi hỏi Route 53 nữa.

Nhìn vào chuỗi này, bạn sẽ thấy mình chỉ cần làm đúng ở **hai chỗ**. Chỗ thứ nhất là **nhà đăng ký**, để ở bước 3 máy chủ `.com` chỉ đúng về Route 53. Chỗ thứ hai là **hosted zone**, để ở bước 4 Route 53 trả đúng IP. Thiếu một trong hai thì tên miền không chạy, và bài này sẽ làm lần lượt cả hai.

##### 1.2. Nhà đăng ký, hosted zone và bản ghi là ba thứ khác nhau

Người mới hay gộp ba khái niệm này làm một, vì ở nhiều nhà cung cấp chúng nằm chung một trang. Tách ra cho rõ:

| Thứ | Nằm ở đâu | Bạn làm gì với nó | Tiền |
|---|---|---|---|
| **Tên miền** | Nhà đăng ký (Route 53 Domains, Namecheap, P.A Việt Nam…) | Mua, gia hạn hằng năm, và khai báo tên miền dùng **name server** nào | Trả theo năm, tuỳ đuôi tên miền |
| **Hosted zone** | Route 53 | Chứa toàn bộ bản ghi của tên miền | 0,50 USD/tháng cho mỗi zone |
| **Bản ghi** (record) | Bên trong hosted zone | Mỗi bản ghi nói một điều: tên này là IP nào (A), là tên nào khác (CNAME), trỏ tới tài nguyên AWS nào (Alias)… | Tính theo số câu hỏi; câu hỏi tới bản ghi Alias trỏ vào tài nguyên AWS thì miễn phí |

Nếu bạn mua tên miền ngay trên Route 53, AWS tự tạo hosted zone và tự khai báo name server giúp bạn. Còn nếu mua ở nơi khác, bước khai báo name server bạn phải tự làm (mục 4). Lab này cố ý dùng một tên miền mua ở nhà đăng ký khác, để bạn thấy rõ từng bước mà AWS thường làm ngầm.

##### 1.3. Các loại bản ghi hay gặp

Hosted zone chứa nhiều loại bản ghi, mỗi loại trả lời một kiểu câu hỏi khác nhau. Bảng dưới liệt kê những loại bạn sẽ gặp thường xuyên, và cột "Ví dụ trong lab" cho biết bài này tạo bản ghi nào:

| Loại | Trả về | Ví dụ trong lab | Ghi chú |
|---|---|---|---|
| **A** | Địa chỉ IPv4 | `legacy` → `192.0.2.10`, `192.0.2.11` | Một bản ghi có thể chứa nhiều IP |
| **AAAA** | Địa chỉ IPv6 | | |
| **CNAME** | Một tên khác, resolver phải tra tiếp tên đó | `www` → `api.example.com` | Không đặt được ở tên miền gốc |
| **Alias** (dạng A/AAAA) | IP của một tài nguyên AWS, Route 53 tự tra giúp | `api` → ALB | Chỉ có ở Route 53; đặt được ở tên miền gốc |
| **TXT** | Một chuỗi chữ tuỳ ý | `"owner=todo-team"` | Hay dùng để chứng minh bạn sở hữu tên miền, hay khai báo SPF cho email |
| **MX** | Máy chủ nhận email của tên miền | | |
| **NS** | Name server của zone | 4 name server `awsdns` | Route 53 tự tạo khi tạo zone |
| **SOA** | Thông tin quản trị của zone | | Route 53 tự tạo khi tạo zone |
| **CAA** | Những CA nào được phép cấp chứng chỉ cho tên miền | | Liên quan tới Bài 22 |

#### 2. Chuẩn bị

Bài này cần hai thứ có sẵn từ trước. Thứ nhất là **một tên miền thật** mà bạn sửa được name server. Trong bài viết, tôi thay tên miền thật của mình bằng `example.com`; khi gõ lệnh, bạn thay bằng tên miền của bạn. Thứ hai là một **ALB đang chạy** để có đích mà trỏ tới. Ta dùng lại stack `infra/asg` của Bài 18–19; vì Bài 19 đã xoá stack này khi dọn dẹp, giờ apply lại và gọi thử `/health` để chắc ALB trả lời:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
terraform -chdir=infra/asg apply
terraform -chdir=infra/asg output api_url
curl -s $(terraform -chdir=infra/asg output -raw api_url)/health
```

```
Apply complete! Resources: 15 added, 0 changed, 0 destroyed.
"http://todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com"
{"status": "ok"}
```

Để các lệnh trong bài ngắn gọn, đặt sẵn hai biến: tên miền của bạn và tên DNS của ALB (bỏ phần `http://` ở đầu).

```bash
DOMAIN=example.com          # thay bằng tên miền của bạn
ALB=$(terraform -chdir=infra/asg output -raw api_url | sed 's#http://##')
```

Một điểm khác với các dịch vụ ta đã học: Route 53 là dịch vụ **toàn cầu**, hosted zone không thuộc region nào. Vì vậy console Route 53 luôn ghi "Global" ở góc trên, và lệnh `aws route53` chạy với region nào cũng cho cùng kết quả.

#### 3. Tạo hosted zone trên console

Việc đầu tiên là tạo "cuốn sổ" chứa bản ghi cho tên miền, tức hosted zone. Lúc này chưa ai trên internet biết tới cuốn sổ đó (mục 4 mới làm việc ấy), nhưng ta vẫn tạo và thêm bản ghi được ngay.

##### 3.1. Trang Hosted zones

Mở **Route 53 → Hosted zones**. Tài khoản lab chưa có zone nào:

![Trang Hosted zones trống]({{ site.baseurl }}/assets/images/post_243/console-01-hosted-zones-empty.jpg)

Bấm **Create hosted zone** để mở form tạo zone.

##### 3.2. Form tạo zone

Form chỉ có vài ô, nhưng ô **Type** quyết định zone này dùng cho internet hay chỉ dùng trong VPC, nên cần chọn đúng:

![Form Create hosted zone: Domain name, Description, Type]({{ site.baseurl }}/assets/images/post_243/console-02-create-zone-top.jpg)

![Form Create hosted zone: Tier và Tags]({{ site.baseurl }}/assets/images/post_243/console-03-create-zone-tier.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Domain name** | Tên miền mà zone này giữ bản ghi | `example.com` (tên miền của bạn) | Khi muốn giao riêng một nhánh cho đội khác: tạo zone cho `dev.example.com` rồi uỷ quyền (mục 4.4) |
| **Description** | Ghi chú để người sau biết zone dùng vào việc gì | `Zone cho lab AWS cho backend developer` | |
| **Type** | **Public**: cả internet tra được. **Private**: chỉ máy trong các VPC bạn gắn vào zone mới tra được | Public | Khi cần tên nội bộ, ví dụ `db.internal` cho database, thì tạo private zone |
| **Tier** | **Standard** là zone thường. **Advanced**, theo mô tả trên form, có thêm các lớp chặn thay đổi rủi ro và lưu lịch sử thay đổi 365 ngày, tính thêm tiền | Standard | Zone production quan trọng mà nhiều người cùng sửa |
| **Tags** | Nhãn để lọc và tính chi phí | `Project = aws-lab` | |

Bấm **Create hosted zone**.

##### 3.3. Hai bản ghi có sẵn: NS và SOA

Zone vừa tạo không trống: Route 53 đã tự thêm 2 bản ghi.

![Zone mới có sẵn bản ghi NS và SOA]({{ site.baseurl }}/assets/images/post_243/console-04-zone-records.jpg)

Ta xem lại bằng CLI, vì các bước sau cần đến zone ID và danh sách name server. Zone ID có trên trang zone; cách dưới lấy nó bằng lệnh để khỏi chép tay:

```bash
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name $DOMAIN --query "HostedZones[0].Id" --output text | cut -d/ -f3)
aws route53 get-hosted-zone --id $ZONE \
  --query "{Zone:HostedZone.[Name,Config.PrivateZone,ResourceRecordSetCount],NS:DelegationSet.NameServers}"
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --output text
```

```
{
    "Zone": [
        "example.com.",
        false,
        2
    ],
    "NS": [
        "ns-1403.awsdns-47.org",
        "ns-236.awsdns-29.com",
        "ns-623.awsdns-13.net",
        "ns-1707.awsdns-21.co.uk"
    ]
}
RESOURCERECORDSETS	example.com.	172800	NS
RESOURCERECORDS	ns-1403.awsdns-47.org.
RESOURCERECORDS	ns-236.awsdns-29.com.
RESOURCERECORDS	ns-623.awsdns-13.net.
RESOURCERECORDS	ns-1707.awsdns-21.co.uk.
RESOURCERECORDSETS	example.com.	900	SOA
RESOURCERECORDS	ns-1403.awsdns-47.org. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 86400
```

Bản ghi **NS** liệt kê 4 name server phụ trách zone này. Để ý rằng chúng nằm ở 4 đuôi khác nhau (`.org`, `.com`, `.net`, `.co.uk`): nếu hệ thống DNS của một đuôi gặp sự cố, resolver vẫn còn ba đường khác để tới Route 53. Mỗi zone được cấp một bộ 4 name server riêng, nên nếu bạn xoá zone rồi tạo lại, bạn sẽ nhận bộ khác và phải khai báo lại ở nhà đăng ký (mục 4.2 kể một lần quên chuyện này). TTL của bản ghi NS là 172800 giây, tức 2 ngày.

Bản ghi **SOA** chứa thông tin quản trị của zone. Phần lớn con số trong đó bạn không cần quan tâm, trừ một chỗ: con số cuối cùng (**86400**) cùng với TTL của chính bản ghi SOA (**900**) quyết định resolver được nhớ câu trả lời "**không có tên này**" trong bao lâu. Quy tắc là lấy số nhỏ hơn, nên ở đây là **900 giây**. Mục 6.3 sẽ gặp lại con số này.

Bạn không cần, và không nên, sửa hay xoá hai bản ghi này.

#### 4. Trỏ tên miền về Route 53

Zone đã có, nhưng mới chỉ Route 53 biết về nó. Theo chuỗi ở mục 1.1, resolver chỉ tìm tới Route 53 khi máy chủ của đuôi tên miền chỉ đường về đó, mà máy chủ này lại đọc thông tin từ nhà đăng ký. Phần này kiểm tra tình trạng hiện tại, sửa name server ở nhà đăng ký, rồi xác nhận rằng cả internet đã tìm đúng đường.

##### 4.1. Hỏi thẳng name server của Route 53

Có một mẹo rất hữu ích trong lúc chờ nhà đăng ký cập nhật: thay vì hỏi resolver, ta hỏi **thẳng** một name server của zone bằng `dig @<name server>`. Cách này bỏ qua toàn bộ chuỗi root → đuôi tên miền, nên nó trả lời được ngay cả khi internet chưa biết gì về zone của bạn:

```bash
dig @ns-1403.awsdns-47.org $DOMAIN SOA +noall +answer +comments
```

Câu lệnh này trả về bản ghi SOA ngay lập tức. Các mục 5 và 6 sẽ dùng đúng cách hỏi này để kiểm tra bản ghi vừa tạo. Ngược lại, nếu hỏi qua resolver như người dùng bình thường, câu trả lời lúc này là lỗi:

```bash
dig $DOMAIN +noall +comments | grep status
```

```
;; ->>HEADER<<- opcode: QUERY, status: SERVFAIL, id: 3691
```

`SERVFAIL` nghĩa là resolver đã đi hỏi nhưng không lấy được câu trả lời hợp lệ. Mục tiếp theo giải thích vì sao.

##### 4.2. Một chuyện thật: name server cũ còn nằm ở nhà đăng ký

Trước khi sửa, tôi muốn biết nhà đăng ký đang khai báo name server nào cho tên miền này. Lệnh `whois` cho biết thông tin đó:

```bash
whois $DOMAIN | grep -i "name server"
```

```
Name Server: NS-388.AWSDNS-48.COM
Name Server: NS-1384.AWSDNS-45.ORG
Name Server: NS-596.AWSDNS-10.NET
Name Server: NS-1815.AWSDNS-34.CO.UK
```

Đây không phải 4 name server của zone vừa tạo. Chúng thuộc về một hosted zone **cũ** mà tôi từng tạo cho tên miền này rồi đã xoá. Zone đã mất, nhưng nhà đăng ký vẫn chỉ đường về đó. Kết quả là mọi resolver đi theo đường này đều bị các name server kia từ chối (`REFUSED`), và cuối cùng báo `SERVFAIL` cho người dùng như ở mục 4.1.

Tình huống này có tên gọi riêng: **dangling NS** (name server treo). Nó không chỉ làm tên miền ngừng hoạt động mà còn **nguy hiểm**. Nếu một người khác tạo được hosted zone cùng tên và được Route 53 xếp đúng vào các name server cũ đó, họ sẽ điều khiển được tên miền của bạn: trỏ nó tới trang lừa đảo, nhận email gửi tới nó… Từ chuyện này có hai bài học:

- Khi xoá một hosted zone, hãy sửa (hay gỡ) name server ở nhà đăng ký **ngay lúc đó**, đừng để tên miền chỉ về một zone không còn tồn tại.
- Mỗi lần tạo lại zone, bạn nhận một bộ name server **khác**, nên luôn phải nhập lại ở nhà đăng ký.

##### 4.3. Sửa name server ở nhà đăng ký

Giờ ta sửa đúng chỗ còn thiếu. Vào trang quản lý tên miền ở nhà đăng ký, tìm mục **Name server** (có nơi gọi là **DNS**), chọn dùng name server riêng (thay vì DNS của nhà đăng ký), rồi nhập 4 name server của zone mới. Nhập không có dấu chấm ở cuối:

```
ns-1403.awsdns-47.org
ns-236.awsdns-29.com
ns-623.awsdns-13.net
ns-1707.awsdns-21.co.uk
```

Mỗi nhà đăng ký có giao diện khác nhau nên bài không chụp màn hình phần này. Thứ tự nhập 4 name server **không quan trọng**: resolver sẽ chọn ngẫu nhiên, hay chọn cái trả lời nhanh nhất. Sau khi bạn lưu, nhà đăng ký gửi thay đổi lên máy chủ quản lý đuôi tên miền (gọi là registry). Việc này thường mất vài phút, có khi vài giờ. Với tôi, lưu lúc 12:43 thì tới 13:15 (khoảng 30 phút) `whois` đã hiện bộ name server mới:

```bash
whois $DOMAIN | grep -i "name server"
```

```
Name Server: NS-1707.AWSDNS-21.CO.UK
Name Server: NS-236.AWSDNS-29.COM
Name Server: NS-1403.AWSDNS-47.ORG
Name Server: NS-623.AWSDNS-13.NET
```

`whois` chỉ cho biết nhà đăng ký đã ghi nhận. Để chắc rằng một câu hỏi DNS thật sự đi đúng đường, dùng `dig +trace`. Lệnh này tự đi lại đúng các bước của mục 1.1 (hỏi root, rồi máy chủ của đuôi, rồi name server của Route 53) mà không nhờ resolver, và in ra câu trả lời ở từng chặng. Lệnh dưới đây tôi chạy sau khi đã tạo bản ghi `api` ở mục 5, để chặng cuối có IP:

```bash
dig +trace api.$DOMAIN A
```

```
.			518141	IN	NS	a.root-servers.net.
.			518141	IN	NS	b.root-servers.net.
...                                       (đủ 13 root server, từ a tới m)
;; Received 525 bytes from 127.0.2.2#53 in 26 ms

com.			172800	IN	NS	...       (các máy chủ của đuôi tên miền)
;; Received 684 bytes from 199.7.91.13#53(d.root-servers.net) in 44 ms

example.com.		3600	IN	NS	ns-236.awsdns-29.com.
example.com.		3600	IN	NS	ns-623.awsdns-13.net.
example.com.		3600	IN	NS	ns-1403.awsdns-47.org.
example.com.		3600	IN	NS	ns-1707.awsdns-21.co.uk.
;; Received 670 bytes from <máy chủ của đuôi>#53 in 29 ms

api.example.com.	60	IN	A	47.131.x.x
api.example.com.	60	IN	A	52.77.x.x
;; Received 217 bytes from 205.251.197.123#53(ns-1403.awsdns-47.org) in 24 ms
```

(Tên miền thật của lab không dùng đuôi `.com`, nên dòng về máy chủ của đuôi đã được lược bớt.)

Đọc từ trên xuống, mỗi khối là một chặng:

- **Chặng 1:** lấy danh sách 13 root server. Thông tin này đến từ resolver trên máy (`127.0.2.2`), vì danh sách root gần như không bao giờ đổi.
- **Chặng 2:** root server chỉ sang các máy chủ phụ trách đuôi tên miền.
- **Chặng 3:** máy chủ của đuôi trả về **4 name server mới** của Route 53. Đây chính là chỗ vừa sửa ở nhà đăng ký, và nó đã đúng. Để ý TTL ở chặng này là 3600 giây, do registry đặt: resolver nào đã nhớ bộ name server cũ thì có thể còn dùng bộ cũ thêm tối đa 1 giờ nữa.
- **Chặng 4:** name server của Route 53 trả về 2 IP của ALB.

Hỏi lại qua resolver như mục 4.1, lần này kết quả là `NOERROR` thay vì `SERVFAIL`:

```bash
dig $DOMAIN +noall +comments | grep status
```

```
;; ->>HEADER<<- opcode: QUERY, status: NOERROR
```

Từ đây, ai trên internet hỏi tên miền của bạn cũng được dẫn tới Route 53.

##### 4.4. Uỷ quyền một tên miền con

Cách làm ở trên chuyển **toàn bộ** `example.com` sang Route 53. Trong thực tế, đôi khi bạn không muốn vậy: `example.com` có thể đang chạy website và email ở một nhà cung cấp DNS khác, và bạn chỉ muốn đưa riêng một nhánh, ví dụ `aws.example.com`, sang Route 53. Khi đó bạn **uỷ quyền** nhánh con:

1. Tạo hosted zone cho `aws.example.com`. Zone này được cấp 4 name server riêng.
2. Ở nơi đang quản lý DNS của `example.com`, thêm một **bản ghi NS** tên `aws`, với giá trị là 4 name server vừa nhận.

Từ đó, resolver hỏi bất kỳ tên nào dưới `aws.example.com` sẽ được DNS của `example.com` chỉ sang Route 53, còn các tên khác vẫn ở chỗ cũ. Cách này cũng rất hay dùng để tách zone theo môi trường, ví dụ `dev.example.com` nằm ở tài khoản AWS của đội dev, còn `example.com` nằm ở tài khoản production.

#### 5. Bản ghi A + Alias tới ALB trên console

Tên miền đã về Route 53, giờ ta tạo bản ghi quan trọng nhất của bài: `api.example.com` trỏ tới ALB. Vì ALB là tài nguyên AWS và IP của nó có thể đổi, ta dùng bản ghi **Alias** thay vì chép IP vào một bản ghi A thường. Mục 7 sẽ so sánh kỹ hai cách.

##### 5.1. Form Create record

Trong trang zone, bấm **Create record**. Form mở ra ở chế độ Quick create, trông như sau khi chưa bật Alias:

![Form Create record khi chưa bật Alias: Value và TTL]({{ site.baseurl }}/assets/images/post_243/console-05-create-record-plain.jpg)

Gõ `api` vào ô **Record name**, rồi bật công tắc **Alias**. Hai ô **Value** và **TTL** biến mất, thay bằng ô **Route traffic to**: thay vì tự nhập IP, bạn chọn một tài nguyên AWS và để Route 53 lo phần IP. Bấm vào ô đó để thấy các loại đích được hỗ trợ:

![Các loại đích của Alias: API Gateway, CloudFront, ALB, NLB, S3…]({{ site.baseurl }}/assets/images/post_243/console-06-alias-targets.jpg)

Chọn **Alias to Application and Classic Load Balancer**, chọn region **Asia Pacific (Singapore)** nơi ALB đang chạy, rồi chọn ALB trong danh sách. Form đã điền xong trông như sau:

![Form đã điền: api, Alias tới ALB todo-asg-tf-alb, Evaluate target health Yes]({{ site.baseurl }}/assets/images/post_243/console-07-create-record-alias.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Record name** | Phần đứng trước tên miền. Để trống nghĩa là bản ghi cho chính tên miền gốc | `api` | |
| **Record type** | Loại bản ghi | `A` | Nếu ALB có IPv6, tạo thêm một bản ghi `AAAA` Alias cùng tên |
| **Alias** | Bật: trỏ vào tài nguyên AWS. Tắt: tự nhập IP hay tên | Bật | Khi đích không phải tài nguyên AWS thì tắt, và dùng A thường hay CNAME |
| **Route traffic to** | Loại đích, region và tài nguyên cụ thể | ALB, Singapore, `dualstack.todo-asg-tf-alb-…` | |
| **Value** (khi tắt Alias) | Các IP (với A) hay một tên (với CNAME), mỗi dòng một giá trị | | |
| **TTL** (khi tắt Alias) | Số giây resolver được nhớ câu trả lời | 300 (mặc định) | Sắp đổi IP thì hạ xuống 60 từ trước (mục 8) |
| **Routing policy** | Cách Route 53 chọn câu trả lời khi có nhiều bản ghi cùng tên | Simple | Bài 21 dùng weighted, latency, failover… |
| **Evaluate target health** | Route 53 xem ALB còn máy khoẻ phía sau hay không | Yes | Chỉ thật sự có tác dụng khi dùng các routing policy ở Bài 21 |
| **Record protection** | Chặn mọi thao tác sửa hay xoá bản ghi cho tới khi gỡ chặn | Tắt | Bật cho bản ghi production quan trọng, tránh xoá nhầm |

Bấm **Create records**. Console báo tạo thành công và cho biết Route 53 sẽ đưa thay đổi tới mọi name server của nó trong vòng 60 giây:

> api.example.com was successfully created. Route 53 propagates your changes to all of the Route 53 authoritative DNS servers within 60 seconds.

##### 5.2. Alias được lưu thế nào

Đã tạo xong, nhưng bên trong Route 53 thực sự lưu gì? Đọc lại bản ghi bằng CLI:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --query "ResourceRecordSets[?Type=='A']"
```

```
[
    {
        "Name": "api.example.com.",
        "Type": "A",
        "AliasTarget": {
            "HostedZoneId": "Z1LMS91P8CMLE5",
            "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com.",
            "EvaluateTargetHealth": true
        }
    }
]
```

Điều đáng chú ý là bản ghi này **không có TTL và không có IP nào**. Nó chỉ lưu **tên DNS của ALB** và **`HostedZoneId` của ALB**. Giá trị `Z1LMS91P8CMLE5` là zone ID cố định mà AWS dùng cho mọi ALB ở region Singapore, không phải zone ID của bạn. Mỗi khi có người hỏi `api.example.com`, Route 53 tự tra IP hiện tại của ALB rồi trả về.

Hỏi thẳng name server để xem câu trả lời mà người dùng sẽ nhận:

```bash
dig @ns-1403.awsdns-47.org api.$DOMAIN A +noall +answer
```

```
api.example.com.	60	IN	A	47.131.x.x
api.example.com.	60	IN	A	52.77.x.x
```

Route 53 trả về 2 IP, vì ALB chạy ở 2 AZ và mỗi AZ có một nút. TTL là **60** giây: đây là TTL do ALB quy định, bạn không đặt được. AWS chọn TTL ngắn vì IP của ALB có thể thay đổi bất cứ lúc nào (khi ALB co giãn hay thay nút). Cũng chính vì vậy mà bạn **không bao giờ** nên chép IP của ALB vào một bản ghi A thường: đến ngày IP đổi, bản ghi của bạn sẽ trỏ vào khoảng không.

Còn tiền tố `dualstack.` ở đầu tên là do console tự chọn phiên bản tên trả về cả IPv4 lẫn IPv6 (nếu ALB bật IPv6). Không có `dualstack.` thì Alias vẫn chạy bình thường, như bản Terraform ở mục 9.

#### 6. Tạo bản ghi bằng CLI

Console tiện để làm vài bản ghi, nhưng khi cần tạo hàng loạt hay đưa vào script, bạn sẽ dùng CLI. Phần này tạo ba bản ghi cùng lúc: một CNAME cho `www`, một TXT, và một bản ghi A thường tên `legacy` mà mục 8 dùng để thử TTL.

##### 6.1. Change batch

Với CLI, mọi thay đổi bản ghi đều đi qua một lệnh duy nhất là `change-resource-record-sets`. Lệnh này nhận một file JSON gọi là **change batch**, liệt kê các thay đổi muốn làm. Điểm hay của change batch là các thay đổi trong một batch được áp dụng **cùng lúc**: hoặc tất cả thành công, hoặc không thay đổi nào được áp dụng, nên zone không bao giờ rơi vào trạng thái nửa vời.

Tạo file `records.json` (thay `example.com` bằng tên miền của bạn):

```json
{
  "Comment": "Bai 20: them www, txt va A record thuong",
  "Changes": [
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "www.example.com",
        "Type": "CNAME",
        "TTL": 300,
        "ResourceRecords": [{ "Value": "api.example.com" }]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "example.com",
        "Type": "TXT",
        "TTL": 300,
        "ResourceRecords": [{ "Value": "\"owner=todo-team\"" }]
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "legacy.example.com",
        "Type": "A",
        "TTL": 3600,
        "ResourceRecords": [{ "Value": "192.0.2.10" }, { "Value": "192.0.2.11" }]
      }
    }
  ]
}
```

| Trường | Nghĩa là gì | Lab | Khi nào nên đổi |
|---|---|---|---|
| `Action` | `CREATE` báo lỗi nếu bản ghi đã tồn tại. `DELETE` xoá bản ghi, và phải ghi **đúng y** bản ghi đang có. `UPSERT` sửa nếu đã có, tạo mới nếu chưa có | `UPSERT` | Dùng `CREATE` khi muốn chắc chắn không ghi đè bản ghi do người khác tạo |
| `Name` | Tên đầy đủ của bản ghi | `www.example.com` | |
| `Type` | Loại bản ghi | CNAME, TXT, A | |
| `TTL` | Số giây resolver được nhớ | 300, 3600 | |
| `ResourceRecords` | Danh sách giá trị | | Giá trị TXT phải có dấu `"` nằm bên trong chuỗi JSON |

Hai IP của `legacy` thuộc dải `192.0.2.0/24`, một dải địa chỉ được dành riêng cho tài liệu và ví dụ, không thuộc máy nào trên internet. Bản ghi này không phục vụ gì cả; nó chỉ có mặt để mục 8 đổi IP và quan sát TTL.

##### 6.2. Gửi và chờ INSYNC

Gửi change batch lên Route 53:

```bash
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://records.json
```

```
{
    "ChangeInfo": {
        "Id": "/change/C0736662VEDIKN907KQR",
        "Status": "PENDING",
        "SubmittedAt": "2026-12-09T12:46:46.979000+00:00",
        "Comment": "Bai 20: them www, txt va A record thuong"
    }
}
```

Lệnh trả về ngay với trạng thái `PENDING`, nghĩa là Route 53 đã nhận thay đổi và đang chép nó ra toàn bộ name server của mình trên khắp thế giới. Trong script, bạn thường muốn chờ việc chép này xong rồi mới làm bước tiếp theo. Lệnh `wait` làm đúng việc đó, nó chỉ trả về khi trạng thái chuyển sang `INSYNC`:

```bash
aws route53 wait resource-record-sets-changed --id /change/C0736662VEDIKN907KQR
aws route53 get-change --id /change/C0736662VEDIKN907KQR --query ChangeInfo.Status
```

```
"INSYNC"
```

Trong lab, từ lúc gửi tới lúc `INSYNC` mất **32 giây**. Cần hiểu đúng `INSYNC`: nó nghĩa là **mọi name server của Route 53** đã có bản ghi mới, chứ không có nghĩa mọi người dùng đã thấy bản ghi mới. Resolver nào đã nhớ câu trả lời cũ thì vẫn dùng câu trả lời cũ cho tới khi hết TTL. Mục 8 sẽ cho thấy điều này bằng số liệu thật.

##### 6.3. Hỏi lại

Kiểm tra từng bản ghi vừa tạo bằng cách hỏi thẳng name server. Câu cuối cố ý hỏi một tên không tồn tại, để xem Route 53 trả lời "không có" như thế nào:

```bash
NS=ns-1403.awsdns-47.org
dig @$NS www.$DOMAIN A +noall +answer
dig @$NS legacy.$DOMAIN A +noall +answer
dig @$NS $DOMAIN TXT +noall +answer
dig @$NS nothing.$DOMAIN A +noall +comments +authority
```

```
www.example.com.	300	IN	CNAME	api.example.com.
api.example.com.	60	IN	A	52.77.x.x
api.example.com.	60	IN	A	47.131.x.x

legacy.example.com.	3600	IN	A	192.0.2.10
legacy.example.com.	3600	IN	A	192.0.2.11

example.com.		300	IN	TXT	"owner=todo-team"

;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN
example.com.		900	IN	SOA	ns-1403.awsdns-47.org. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 86400
```

Có hai điều đáng để ý trong kết quả:

- Khi hỏi `www` loại A, Route 53 trả về bản ghi CNAME (`www` là `api.example.com`) **và kèm luôn** bản ghi A của `api`. Vì `api` nằm cùng zone, Route 53 tra giúp luôn, nhờ đó resolver đỡ phải hỏi thêm một lần nữa.
- Với tên không tồn tại, Route 53 trả `NXDOMAIN` kèm bản ghi SOA. Như đã nói ở mục 3.3, resolver sẽ nhớ câu trả lời "không có" này trong **900 giây**. Hệ quả thực tế: nếu ai đó (hay một health check, hay chính bạn khi thử) hỏi `new.example.com` **trước** khi bạn tạo nó, resolver đó có thể tiếp tục trả lời "không có" thêm tới 15 phút, dù bản ghi đã được tạo.

#### 7. CNAME hay Alias

Ta đã có `api` và `www`. Giờ giả sử bạn muốn người dùng gõ `example.com` trơn, không có `www` hay `api` phía trước, cũng vào được API. Cách đầu tiên nhiều người nghĩ tới là tạo một CNAME trỏ về ALB, giống như cách làm với `www`. Thử xem.

##### 7.1. CNAME ở tên miền gốc: bị từ chối

```bash
cat > apex-cname.json <<EOF
{"Changes":[{"Action":"CREATE","ResourceRecordSet":{"Name":"$DOMAIN","Type":"CNAME","TTL":300,
  "ResourceRecords":[{"Value":"$ALB"}]}}]}
EOF
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://apex-cname.json
```

```
aws: [ERROR]: An error occurred (InvalidChangeBatch) when calling the ChangeResourceRecordSets operation: [RRSet of type CNAME with DNS name example.com. is not permitted at apex in zone example.com.]
```

Route 53 từ chối, và đây không phải giới hạn riêng của AWS mà là luật của DNS: một tên đã có CNAME thì **không được có thêm bản ghi nào khác**. CNAME về bản chất nói "tên này chỉ là biệt danh của tên kia", nên nó không thể đứng cạnh các bản ghi khác. Mà tên miền gốc thì luôn có sẵn NS và SOA (mục 3.3), nên không bao giờ đặt CNAME ở đó được, với bất kỳ nhà cung cấp DNS nào.

##### 7.2. Alias ở tên miền gốc: được

Alias giải quyết đúng vấn đề này. Với người hỏi, Alias trông như một bản ghi A bình thường, nên nó đứng chung với NS và SOA mà không vi phạm luật nào:

```bash
cat > apex-alias.json <<EOF
{
  "Changes": [
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "$DOMAIN",
        "Type": "A",
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.$ALB",
          "EvaluateTargetHealth": true
        }
      }
    }
  ]
}
EOF
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://apex-alias.json --query ChangeInfo.Status
dig @$NS $DOMAIN A +noall +answer
```

```
"PENDING"
example.com.		60	IN	A	52.77.x.x
example.com.		60	IN	A	47.131.x.x
```

Tên miền gốc giờ trả về 2 IP của ALB. Khi viết Alias bằng CLI, bạn phải tự điền `HostedZoneId` của ALB (trên console thì form tự điền). Giá trị này lấy được từ chính ALB:

```bash
aws elbv2 describe-load-balancers --names todo-asg-tf-alb --query "LoadBalancers[0].[DNSName,CanonicalHostedZoneId]" --output text
```

```
todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com	Z1LMS91P8CMLE5
```

##### 7.3. So sánh

Đặt hai loại bản ghi cạnh nhau, khác biệt khá rõ:

| | CNAME | Alias |
|---|---|---|
| Trả về gì | Một tên khác; resolver phải tra tiếp tên đó | IP luôn, giống bản ghi A/AAAA |
| Đặt ở tên miền gốc | Không được | Được |
| Trỏ tới đâu | Bất kỳ tên nào, kể cả ngoài AWS | Một số tài nguyên AWS: ALB, NLB, CloudFront, API Gateway, S3 website, Global Accelerator, VPC endpoint, bản ghi khác trong cùng zone… Không trỏ được tới tên DNS của một máy EC2 |
| TTL | Bạn tự đặt | Theo đích (ALB là 60 giây) |
| Tiền cho mỗi câu hỏi | Tính như bình thường | Miễn phí khi đích là tài nguyên AWS |
| Theo dõi sức khoẻ đích | Không | Có (`EvaluateTargetHealth`) |
| Thuộc chuẩn DNS | Có, DNS nào cũng hỗ trợ | Không, chỉ Route 53 có |

Từ bảng này rút ra một quy tắc đơn giản: **đích là tài nguyên AWS thì dùng Alias**. CNAME dành cho trường hợp đích nằm ngoài AWS, ví dụ trỏ `docs.example.com` tới trang tài liệu bạn host trên một dịch vụ khác.

#### 8. TTL: vì sao đổi bản ghi mà khách vẫn vào chỗ cũ

Đây là chuyện mà gần như ai làm DNS cũng từng gặp: bạn đổi IP trong bản ghi, `dig` vào name server thấy IP mới, nhưng người dùng vẫn báo vào máy cũ. Nguyên nhân nằm ở TTL. Mỗi bản ghi (trừ Alias, vốn lấy TTL theo đích) có một TTL, và **resolver** sẽ nhớ câu trả lời trong đúng chừng ấy giây, trả lại từ bộ nhớ mà không hỏi Route 53. Đổi bản ghi trong zone chỉ là đổi ở **name server**; người dùng chỉ thấy thay đổi khi bộ nhớ trong resolver của họ hết hạn. Phần này đo hiện tượng đó bằng số liệu thật.

##### 8.1. Thử: đổi IP của `legacy` (TTL 3600)

Bản ghi `legacy` tạo ở mục 6 có TTL 3600 giây (1 giờ) và hai IP `192.0.2.10`, `192.0.2.11`. Ta sẽ đổi nó thành một IP duy nhất `192.0.2.20`, rồi quan sát cùng lúc ba nơi: name server của Route 53 (nguồn gốc), resolver Cloudflare `1.1.1.1` và resolver Google `8.8.8.8` (hai resolver mà rất nhiều người dùng thật đang dùng). Trước đó tôi đã hỏi `legacy` qua hai resolver này vài lần, để chúng đã kịp nhớ IP cũ.

Change batch đổi IP, `legacy-new.json`:

```json
{"Changes":[{"Action":"UPSERT","ResourceRecordSet":{
  "Name":"legacy.example.com","Type":"A","TTL":3600,
  "ResourceRecords":[{"Value":"192.0.2.20"}]}}]}
```

Đoạn script dưới (chạy bằng `bash`) định nghĩa hàm `q` hỏi cả ba nơi, rồi gọi hàm này trước khi đổi, ngay sau khi đổi xong, sau 1 phút và sau 3 phút:

```bash
q() {
  for r in ns-1403.awsdns-47.org 1.1.1.1 8.8.8.8; do
    printf "  %-22s %s\n" "@$r" "$(dig -4 @$r legacy.$DOMAIN A +noall +answer | awk '{print $2, $5}' | sort | tr '\n' ' ')"
  done
}
echo "$(date +%T) trước khi đổi"; q
CID=$(aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://legacy-new.json \
  --query ChangeInfo.Id --output text)
aws route53 wait resource-record-sets-changed --id $CID
echo "$(date +%T) đã INSYNC"; q
sleep 60;  echo "$(date +%T) 1 phút sau"; q
sleep 120; echo "$(date +%T) 3 phút sau"; q
```

Mỗi dòng kết quả gồm `TTL còn lại` và `IP` mà nơi đó trả về:

```
13:22:31 trước khi đổi
  @ns-1403.awsdns-47.org 3600 192.0.2.10 3600 192.0.2.11
  @1.1.1.1               3600 192.0.2.10 3600 192.0.2.11
  @8.8.8.8               3600 192.0.2.10 3600 192.0.2.11
13:23:04 đã INSYNC
  @ns-1403.awsdns-47.org 3600 192.0.2.20
  @1.1.1.1               3600 192.0.2.20
  @8.8.8.8               3600 192.0.2.20
13:24:04 1 phút sau
  @ns-1403.awsdns-47.org 3600 192.0.2.20
  @1.1.1.1               3507 192.0.2.10 3507 192.0.2.11
  @8.8.8.8               3539 192.0.2.20
13:26:05 3 phút sau
  @ns-1403.awsdns-47.org 3600 192.0.2.20
  @1.1.1.1               3387 192.0.2.10 3387 192.0.2.11
  @8.8.8.8               3600 192.0.2.20
```

Kết quả này nói lên khá nhiều điều:

- **Name server của Route 53** luôn trả TTL đúng 3600 và chuyển sang IP mới ngay khi `INSYNC`. Đây là nguồn gốc, nó không "nhớ" gì cả.
- **Ở resolver, TTL đếm lùi.** Lúc 13:24:04, Cloudflare trả IP cũ với TTL 3507, nghĩa là bản nhớ này được lấy từ Route 53 cách đó 3600 − 3507 = 93 giây, tức lúc 13:22:31, **trước khi** ta đổi. Bản nhớ này sẽ tiếp tục trả IP cũ cho tới khoảng 14:22, một tiếng sau khi nó được lấy.
- **Cùng một địa chỉ `1.1.1.1` mà lúc trả IP mới, lúc trả IP cũ.** Lý do: phía sau một địa chỉ resolver công cộng là **rất nhiều máy cache**, và mỗi máy nhớ riêng. Câu hỏi lúc 13:23:04 tình cờ rơi vào một máy chưa nhớ gì, nên nó hỏi Route 53 và nhận IP mới. Câu hỏi lúc 13:24:04 lại rơi vào một máy đã nhớ IP cũ từ 13:22:31. Với người dùng thật, điều này có nghĩa là trong suốt một giờ, có người vào máy mới, có người vào máy cũ, và cùng một người cũng có thể lúc vào chỗ này lúc vào chỗ kia.

Còn một phép thử nữa, mạnh tay hơn. Ở phần dọn tài nguyên cuối bài, tôi xoá hẳn bản ghi `legacy` lúc 13:26. Hai phút sau hỏi lại:

```
13:28:20
  @ns-1403.awsdns-47.org NXDOMAIN
  @1.1.1.1               NXDOMAIN
  @8.8.8.8               NOERROR 3103 192.0.2.11 3103 192.0.2.10
  @ns-1403.awsdns-47.org NXDOMAIN
  @1.1.1.1               NXDOMAIN
  @8.8.8.8               NXDOMAIN
```

Bản ghi đã không còn trên Route 53, vậy mà một máy cache của Google vẫn trả về **hai IP ban đầu** (thậm chí không phải IP `192.0.2.20` vừa đổi), và còn 3103 giây nữa nó mới quên. Xoá bản ghi cũng không làm người dùng "thấy ngay" hơn đổi bản ghi.

##### 8.2. Đổi bản ghi mà không để khách kẹt ở chỗ cũ

Bạn không xoá được bộ nhớ của resolver người khác, nhưng bạn quyết định được resolver nhớ bao lâu. Quy trình an toàn khi cần đổi IP:

1. **Trước** ngày đổi, hạ TTL của bản ghi xuống thấp, ví dụ 60 giây. Phải làm sớm hơn thời điểm đổi ít nhất bằng TTL hiện tại (với `legacy` là 1 giờ).
2. Chờ cho TTL cũ hết hạn. Lúc này mọi resolver chỉ còn nhớ bản ghi tối đa 60 giây.
3. Đổi IP. Người dùng chuyển sang chỗ mới trong khoảng 1 phút.
4. Khi mọi thứ ổn định, nâng TTL lên lại.

Vì sao không để TTL thấp mãi cho tiện? Vì TTL nào cũng có cái giá của nó:

| TTL | Lợi | Hại |
|---|---|---|
| Thấp (60 giây) | Đổi bản ghi có tác dụng nhanh; failover chuyển nhanh (Bài 21) | Resolver hỏi Route 53 nhiều hơn, nên tốn tiền hơn với bản ghi thường; người dùng cũng phải chờ tra DNS thường xuyên hơn |
| Cao (3600, 86400 giây) | Ít câu hỏi, người dùng ít phải chờ tra DNS | Đổi bản ghi rất chậm có tác dụng; lỡ cấu hình sai thì sửa cũng chậm |

Với Alias trỏ tới ALB, bạn không phải đau đầu chuyện này: TTL luôn là 60 giây do AWS đặt. Đó cũng là một lý do nữa để dùng Alias cho tài nguyên AWS, vì khi IP của ALB đổi, người dùng theo kịp trong khoảng 1 phút.

Cuối cùng, câu trả lời "không có tên này" cũng có TTL (900 giây, theo bản ghi SOA ở mục 3.3). Trước khi tạo lại các bản ghi cho lab này, tôi đã lỡ hỏi `api` qua hai resolver và nhận về:

```
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN
example.com.		900	IN	SOA	ns-1403.awsdns-47.org. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 86400
```

Lần đó tôi may mắn: tạo bản ghi xong, câu hỏi tiếp theo rơi vào một máy cache chưa nhớ câu `NXDOMAIN`, nên thấy IP ngay. Không phải lúc nào cũng may như vậy, nên tốt nhất là đừng hỏi một tên trước khi tạo nó.

#### 9. Làm bằng Terraform

Đến đây bạn đã tạo bản ghi bằng console và CLI. Trong dự án thật, bản ghi DNS nên nằm trong code giống mọi hạ tầng khác, để ai sửa gì cũng có lịch sử và review. Phần này viết lại bản ghi A Alias và CNAME bằng Terraform.

##### 9.1. Code

Trước khi viết, cần quyết định một chuyện: Terraform có nên quản lý luôn hosted zone không? Trong series này thì không. Hosted zone sống lâu hơn mọi stack (các bài sau còn dùng), và nếu lỡ `terraform destroy` làm mất zone thì phải tạo lại và khai báo lại name server ở nhà đăng ký. Vì vậy stack mới `infra/dns` chỉ **đọc** zone có sẵn bằng data source, còn các **bản ghi** thì để Terraform tạo và quản lý. Để không đụng tới các bản ghi đã tạo bằng tay ở trên, bản ghi của Terraform dùng tên `tf-api` và `tf-www`.

`infra/dns/variables.tf`:

```hcl
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "domain" {
  description = "Tên miền đã có hosted zone trong Route 53"
  type        = string
}

variable "alb_name" {
  description = "ALB mà bản ghi tf-api sẽ trỏ tới"
  type        = string
  default     = "todo-asg-tf-alb"
}
```

`infra/dns/main.tf`:

```hcl
# Hosted zone tạo bằng console ở mục 3, sống lâu hơn stack này,
# nên chỉ đọc nó bằng data source thay vì để Terraform quản lý.
data "aws_route53_zone" "main" {
  name         = var.domain
  private_zone = false
}

data "aws_lb" "api" {
  name = var.alb_name
}

# A + Alias: tf-api.<domain> -> ALB
resource "aws_route53_record" "api" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "tf-api.${var.domain}"
  type    = "A"

  alias {
    name                   = data.aws_lb.api.dns_name
    zone_id                = data.aws_lb.api.zone_id
    evaluate_target_health = true
  }
}

# CNAME: tf-www.<domain> -> tf-api.<domain>
resource "aws_route53_record" "www" {
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "tf-www.${var.domain}"
  type    = "CNAME"
  ttl     = 300
  records = [aws_route53_record.api.fqdn]
}
```

`infra/dns/outputs.tf`:

```hcl
output "zone_id" { value = data.aws_route53_zone.main.zone_id }
output "name_servers" { value = data.aws_route53_zone.main.name_servers }
output "api_fqdn" { value = aws_route53_record.api.fqdn }
output "www_fqdn" { value = aws_route53_record.www.fqdn }
```

`infra/dns/terraform.tfvars`:

```hcl
domain = "example.com"
```

Hai file `versions.tf` và `providers.tf` chép nguyên từ `infra/asg` (provider AWS `~> 6.0`, có `default_tags` gắn `Project = aws-lab`). Riêng bản ghi Route 53 không nhận tag, nên `default_tags` không áp vào chúng.

Có ba chỗ trong code dễ viết sai, đáng đọc kỹ:

- Trong khối `alias`, `zone_id` lấy từ `data.aws_lb.api.zone_id`, tức zone ID **của ALB** (`Z1LMS91P8CMLE5`), không phải zone ID của hosted zone. Nhầm hai giá trị này là lỗi hay gặp nhất khi viết Alias, và Route 53 sẽ báo lỗi không tìm thấy đích.
- Bản ghi Alias **không có** `ttl`. Nếu bạn viết `ttl` cùng với khối `alias`, Terraform sẽ báo lỗi, vì TTL của Alias do đích quyết định.
- `records` của bản ghi CNAME tham chiếu tới `aws_route53_record.api.fqdn`. Nhờ tham chiếu này, Terraform hiểu `tf-www` phụ thuộc `tf-api` nên tạo `tf-api` trước.

##### 9.2. Apply

Khởi tạo stack và xem kế hoạch trước khi tạo:

```bash
cd infra/dns
terraform init
terraform plan -out tfplan
```

```
  # aws_route53_record.api will be created
  + resource "aws_route53_record" "api" {
      + allow_overwrite = (known after apply)
      + fqdn            = (known after apply)
      + id              = (known after apply)
      + name            = "tf-api.example.com"
      + type            = "A"
      + zone_id         = "Z02464652Y9U835DDUAP6"

      + alias {
          + evaluate_target_health = true
          + name                   = "todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com"
          + zone_id                = "Z1LMS91P8CMLE5"
        }
    }

  # aws_route53_record.www will be created
  + resource "aws_route53_record" "www" {
      + allow_overwrite = (known after apply)
      + fqdn            = (known after apply)
      + id              = (known after apply)
      + name            = "tf-www.example.com"
      + records         = (known after apply)
      + ttl             = 300
      + type            = "CNAME"
      + zone_id         = "Z02464652Y9U835DDUAP6"
    }

Plan: 2 to add, 0 to change, 0 to destroy.
```

Kế hoạch đúng như mong đợi: tạo 2 bản ghi, không đụng gì khác. Trong khối `alias`, `zone_id` là `Z1LMS91P8CMLE5` của ALB, còn `zone_id` bên ngoài là zone của bạn. Apply:

```bash
terraform apply tfplan
```

```
aws_route53_record.api: Creating...
aws_route53_record.api: Creation complete after 48s [id=Z02464652Y9U835DDUAP6_tf-api.example.com_A]
aws_route53_record.www: Creating...
aws_route53_record.www: Creation complete after 47s [id=Z02464652Y9U835DDUAP6_tf-www.example.com_CNAME]

Apply complete! Resources: 2 added, 0 changed, 0 destroyed.

Outputs:

api_fqdn = "tf-api.example.com"
name_servers = tolist([
  "ns-1403.awsdns-47.org",
  "ns-236.awsdns-29.com",
  "ns-623.awsdns-13.net",
  "ns-1707.awsdns-21.co.uk",
])
www_fqdn = "tf-www.example.com"
zone_id = "Z02464652Y9U835DDUAP6"
```

Mỗi bản ghi mất gần **50 giây**, lâu hơn nhiều so với tài nguyên thường. Lý do là Terraform chờ cho tới khi thay đổi đạt `INSYNC` rồi mới báo xong, giống lệnh `wait` ở mục 6.2. Hai bản ghi được tạo lần lượt chứ không song song, vì `tf-www` phụ thuộc `tf-api`.

Mở lại trang zone trên console, bạn sẽ thấy đủ 9 bản ghi, tạo bằng cả ba cách:

![Zone có 9 bản ghi: Alias ở apex, NS, SOA, TXT, api, legacy, tf-api, tf-www, www]({{ site.baseurl }}/assets/images/post_243/console-08-records-all.jpg)

#### 10. Kiểm tra: tên miền có chạy đúng không

Phần kiểm tra đi từ dễ tới khó: đọc lại cấu hình xem có gì sai mắt không, nhờ Route 53 tự trả lời, và cuối cùng là thử thật từ internet như một người dùng.

##### 10.1. Đọc lại cấu hình

Liệt kê toàn bộ bản ghi trong zone, chỉ lấy những cột cần đối chiếu:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE \
  --query "ResourceRecordSets[].[Name,Type,TTL,AliasTarget.DNSName,ResourceRecords[0].Value]" --output table
```

```
+----------------------+--------+---------+--------------------------------------------------------------------------+---------------------------------------------------------------------------------+
|  example.com.        |  A     |  None   |  dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com.  |  None                                                                           |
|  example.com.        |  NS    |  172800 |  None                                                                    |  ns-1403.awsdns-47.org.                                                         |
|  example.com.        |  SOA   |  900    |  None                                                                    |  ns-1403.awsdns-47.org. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 86400  |
|  example.com.        |  TXT   |  300    |  None                                                                    |  "owner=todo-team"                                                              |
|  api.example.com.    |  A     |  None   |  dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com.  |  None                                                                           |
|  legacy.example.com. |  A     |  3600   |  None                                                                    |  192.0.2.10                                                                     |
|  tf-api.example.com. |  A     |  None   |  todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com.            |  None                                                                           |
|  tf-www.example.com. |  CNAME |  300    |  None                                                                    |  tf-api.example.com                                                             |
|  www.example.com.    |  CNAME |  300    |  None                                                                    |  api.example.com                                                                |
+----------------------+--------+---------+--------------------------------------------------------------------------+---------------------------------------------------------------------------------+
```

Khi đọc bảng này, hãy kiểm tra ba điều: các bản ghi Alias không có TTL (cột TTL là `None`); các CNAME trỏ tới tên chứ không phải IP; và không có IP nào của ALB bị chép tay vào bản ghi A thường. Cả ba đều đúng.

##### 10.2. Hỏi Route 53

Lệnh `test-dns-answer` nhờ chính Route 53 trả lời một câu hỏi DNS, tương tự như `dig` thẳng vào name server nhưng chạy qua API của AWS. Nó tiện khi bạn ở trong mạng chặn DNS ra ngoài, hay khi tên miền chưa trỏ về Route 53:

```bash
aws route53 test-dns-answer --hosted-zone-id $ZONE --record-name api.$DOMAIN --record-type A
aws route53 test-dns-answer --hosted-zone-id $ZONE --record-name www.$DOMAIN --record-type A --query RecordData
aws route53 test-dns-answer --hosted-zone-id $ZONE --record-name www.$DOMAIN --record-type CNAME --query RecordData
```

```
{
    "Nameserver": "205.251.197.123",
    "RecordName": "api.example.com",
    "RecordType": "A",
    "RecordData": [
        "52.77.x.x",
        "47.131.x.x"
    ],
    "ResponseCode": "NOERROR",
    "Protocol": "UDP"
}
[]
[
    "api.example.com."
]
```

`api` trả đúng 2 IP của ALB. Riêng câu hỏi thứ hai, hỏi `www` loại A, trả về rỗng: khác với `dig` ở mục 6.3, `test-dns-answer` không tự đi theo CNAME. Hỏi đúng loại CNAME (câu thứ ba) thì thấy `www` trỏ về `api`. Đây không phải lỗi bản ghi, chỉ là giới hạn của lệnh này.

##### 10.3. Thử thật qua internet

Bước quan trọng nhất là thử như một người dùng thật: từ máy ở nhà, qua resolver bình thường, gọi API bằng tên miền. Thử cả ba tên ta đã tạo:

```bash
curl -s http://api.$DOMAIN/health; echo
curl -s http://www.$DOMAIN/api/info; echo
curl -s http://$DOMAIN/api/info; echo
```

```
{"status": "ok"}
{"version": "v2", "host": "ip-10-0-11-176.ap-southeast-1.compute.internal"}
{"version": "v2", "host": "ip-10-0-11-176.ap-southeast-1.compute.internal"}
```

Cả ba đường đều tới được ALB: `api` qua Alias, `www` qua CNAME rồi tới `api`, và tên miền gốc qua Alias. Để chắc rằng kết quả không phải nhờ cache trên máy bạn, hãy thử thêm từ một mạng khác, ví dụ điện thoại tắt Wi-Fi dùng 4G.

Từ giờ tên miền đã chạy thật trên internet, nên ở Bài 21 và Bài 22, ta kiểm tra được cả qua resolver lẫn bằng cách hỏi thẳng name server.

#### Dọn tài nguyên

Phần dọn của bài này khác các bài trước ở chỗ ta **giữ lại** một số thứ. Hosted zone được giữ, vì Bài 21 và 22 còn dùng (và tạo lại thì phải khai báo lại name server). Bản ghi `api` cũng được giữ, vì Bài 22 sẽ gắn HTTPS cho đúng tên này. Những bản ghi còn lại thì xoá.

**Bản ghi do Terraform tạo** xoá bằng `destroy`:

```bash
terraform -chdir=infra/dns destroy
```

Lệnh này xoá 2 bản ghi `tf-api` và `tf-www`. (Tôi chạy lệnh này sau khi làm xong Bài 21, lúc stack có thêm health check và bản ghi routing, nên lần của tôi báo `Destroy complete! Resources: 7 destroyed.`)

**Bản ghi tạo bằng console và CLI** phải xoá bằng change batch với `Action` là `DELETE`. Vướng mắc là `DELETE` đòi bạn ghi **đúng y** nội dung bản ghi đang có (cả TTL, cả từng giá trị), viết tay rất dễ sai. Cách an toàn hơn là đọc bản ghi ra từ Route 53, rồi dùng một đoạn Python ngắn biến chúng thành change batch `DELETE`. Câu truy vấn dưới đây lấy mọi bản ghi trừ NS, SOA và `api`:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE \
  --query "ResourceRecordSets[?Type!='NS' && Type!='SOA' && Name!='api.$DOMAIN.']" > lab20-records.json
python3 -c '
import json; r = json.load(open("lab20-records.json"))
print(json.dumps({"Changes": [{"Action": "DELETE", "ResourceRecordSet": x} for x in r]}))' > delete20.json
CID=$(aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://delete20.json \
  --query ChangeInfo.Id --output text)
aws route53 wait resource-record-sets-changed --id $CID && echo INSYNC
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --query "ResourceRecordSets[].[Name,Type]" --output text
```

```
INSYNC
example.com.	NS
example.com.	SOA
api.example.com.	A
```

Zone chỉ còn lại NS, SOA và `api`, đúng như dự định. Bạn không xoá được NS và SOA ở tên miền gốc (Route 53 báo lỗi nếu thử). Nếu sau này muốn bỏ hẳn zone, thứ tự là: xoá nốt `api` (và mọi bản ghi khác), chạy `aws route53 delete-hosted-zone --id $ZONE`, rồi **sửa name server ở nhà đăng ký** ngay, để không lặp lại chuyện dangling NS ở mục 4.2.

Còn stack `infra/asg` (ALB và các máy): nếu bạn học tiếp Bài 21 ngay thì giữ nguyên; nếu nghỉ lâu thì chạy `terraform -chdir=infra/asg destroy` cho đỡ tốn tiền. Bản ghi `api` trỏ Alias tới một ALB đã bị xoá thì chỉ trả về rỗng, không gây lỗi gì và không tốn tiền.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| Hosted zone | Giữ | 0,50 USD/tháng |
| Bản ghi `api` | Giữ cho Bài 22 | Không đáng kể |
| Bản ghi ở tên miền gốc, `www`, `legacy`, TXT, `tf-api`, `tf-www` | Đã xoá | Không đáng kể |
| ALB + ASG (`infra/asg`) | Tuỳ bạn | Có, khoảng 0,057 USD/giờ |

#### Tóm tắt

- Một câu hỏi DNS đi theo đường: máy bạn → **resolver** → root → máy chủ của đuôi tên miền → **name server của Route 53**. Bạn chỉ cần làm đúng ở hai chỗ: **name server ở nhà đăng ký** và **bản ghi trong hosted zone**.
- **Hosted zone** tốn 0,50 USD/tháng và có sẵn hai bản ghi NS (4 name server ở 4 đuôi khác nhau) và SOA. Mỗi lần tạo lại zone, bạn nhận bộ name server mới và phải khai báo lại ở nhà đăng ký.
- Xoá zone mà quên sửa nhà đăng ký sẽ gây ra **dangling NS**: tên miền ngừng chạy và có nguy cơ bị người khác chiếm.
- `dig @<name server>` hỏi thẳng Route 53, dùng được cả trước khi nhà đăng ký cập nhật xong. `test-dns-answer` làm việc tương tự qua API, nhưng không đi theo CNAME.
- Thay đổi bản ghi bằng CLI là một **change batch** (`CREATE`, `UPSERT`, `DELETE`), đi từ `PENDING` tới `INSYNC` trong khoảng 30–50 giây. `INSYNC` chỉ nghĩa là Route 53 đã cập nhật xong; người dùng còn phải chờ TTL.
- **CNAME không đặt được ở tên miền gốc**, còn **Alias** thì được. Alias trả IP luôn, miễn phí câu hỏi tới tài nguyên AWS, và lấy TTL theo đích. Đích là tài nguyên AWS thì dùng Alias.
- Resolver nhớ câu trả lời trong TTL, kể cả khi bản ghi đã đổi hay đã bị xoá. Một resolver công cộng gồm nhiều máy cache nhớ riêng, nên trong thời gian TTL người dùng có thể lúc vào chỗ mới, lúc vào chỗ cũ. Muốn đổi nhanh thì hạ TTL từ trước.
- Câu trả lời "không có tên này" cũng được nhớ (lab: 900 giây theo SOA).
- Với Terraform: đọc zone có sẵn bằng `data "aws_route53_zone"`, tạo bản ghi bằng `aws_route53_record`. Khối Alias dùng `zone_id` **của ALB** và không có `ttl`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Trỏ tên miền gốc `example.com` vào ALB / CloudFront / S3 website" | Bản ghi **A Alias** (CNAME không đặt được ở tên miền gốc) |
| "Giảm chi phí câu hỏi DNS tới ELB/CloudFront" | **Alias** (câu hỏi tới tài nguyên AWS miễn phí) |
| "Trỏ `docs.example.com` tới một dịch vụ bên ngoài AWS" | **CNAME** |
| "Tên nội bộ chỉ phân giải được trong VPC" | **Private hosted zone** gắn với VPC (VPC phải bật DNS hostnames và DNS support) |
| "Mua tên miền ở nhà đăng ký khác, muốn dùng Route 53" | Tạo public hosted zone, rồi sửa **NS ở nhà đăng ký** thành 4 name server của zone |
| "Đội khác quản lý `dev.example.com` ở tài khoản riêng" | Hosted zone riêng cho tên con + **bản ghi NS** ở zone cha |
| "Đã đổi bản ghi nhưng một số người dùng vẫn vào IP cũ" | **TTL** chưa hết; lần sau hạ TTL trước khi đổi |
| "Bản ghi trỏ vào ALB nên dùng IP nào?" | Không dùng IP; tạo **Alias** tới tên ALB (IP của ALB đổi được) |

#### Câu hỏi ôn tập

**Câu 1.** Công ty muốn người dùng vào `example.com` (không có `www`) thì tới một Application Load Balancer. DNS dùng Route 53. Cách nào đúng?

- A. Bản ghi CNAME `example.com` trỏ tới tên DNS của ALB.
- B. Bản ghi A `example.com` với IP hiện tại của ALB.
- C. Bản ghi A Alias `example.com` trỏ tới ALB.
- D. Bản ghi MX `example.com` trỏ tới ALB.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Tên miền gốc luôn có NS và SOA nên không đặt CNAME được (phương án A bị Route 53 từ chối, lab đã thấy lỗi `InvalidChangeBatch`). B sai vì IP của ALB có thể đổi bất cứ lúc nào. D sai vì MX dành cho email.
</details>

**Câu 2.** Một công ty mua `example.com` ở một nhà đăng ký bên ngoài và tạo public hosted zone trên Route 53, thêm đủ bản ghi. Nhưng `dig example.com` qua resolver công cộng vẫn không ra kết quả. Thiếu bước nào?

- A. Bật DNSSEC cho hosted zone.
- B. Sửa name server ở nhà đăng ký thành 4 name server trong bản ghi NS của hosted zone.
- C. Tạo thêm bản ghi SOA.
- D. Chuyển hosted zone sang private.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Máy chủ của đuôi `.com` chỉ dẫn resolver tới những name server mà nhà đăng ký khai báo. Chưa sửa ở nhà đăng ký thì không ai hỏi tới Route 53. C sai vì SOA có sẵn khi tạo zone. D sai vì private zone chỉ dùng được trong VPC.
</details>

**Câu 3.** Đội vận hành đổi bản ghi A của `app.example.com` (TTL 86400) sang IP máy chủ mới. Một giờ sau, nhiều người dùng vẫn vào máy chủ cũ. Lần sau nên làm gì để chuyển nhanh hơn?

- A. Hạ TTL xuống (ví dụ 60 giây) ít nhất một khoảng TTL cũ trước khi đổi IP, đổi xong thì tăng lại.
- B. Xoá rồi tạo lại hosted zone.
- C. Dùng CNAME thay cho A.
- D. Gọi `get-change` cho tới khi `INSYNC`.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Resolver được phép nhớ câu trả lời cũ cho tới hết TTL (ở đây là 1 ngày). Hạ TTL trước, chờ TTL cũ hết hạn, rồi mới đổi. B còn làm hỏng tên miền vì zone mới có name server khác. C không thay đổi chuyện resolver nhớ câu trả lời. D vô ích: `INSYNC` chỉ cho biết name server của Route 53 đã có bản ghi mới, không xoá được bộ nhớ của resolver.
</details>

**Câu 4.** Ứng dụng chạy trong VPC cần gọi cơ sở dữ liệu bằng tên `db.corp.internal`. Tên này không được phân giải từ internet. Chọn gì?

- A. Public hosted zone `corp.internal`.
- B. Private hosted zone `corp.internal` gắn với VPC, bản ghi `db`.
- C. Sửa file `/etc/hosts` trên mọi máy.
- D. Bản ghi Alias trong public hosted zone.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Private hosted zone chỉ trả lời câu hỏi đến từ các VPC được gắn (qua resolver của VPC). A làm tên lộ ra internet. C khó quản lý khi máy liên tục được thêm bớt. D vẫn là public.
</details>

**Câu 5.** Bản ghi nào sau đây **không** thể là đích của một bản ghi Alias trong Route 53?

- A. Một CloudFront distribution.
- B. Một S3 bucket bật static website hosting.
- C. Tên DNS public của một EC2 instance (`ec2-…compute.amazonaws.com`).
- D. Một bản ghi khác trong cùng hosted zone.

<details markdown="1">
<summary>Đáp án</summary>

**C.** Alias chỉ trỏ được tới một số loại tài nguyên AWS (ELB, CloudFront, S3 website, API Gateway, Global Accelerator, VPC interface endpoint…) và tới bản ghi khác trong cùng zone. Muốn trỏ một tên tới máy EC2 thì dùng bản ghi A với Elastic IP, hay tốt hơn là đặt máy sau ALB.
</details>

Ở bài này, mỗi tên chỉ có đúng một đích. Bài sau, Route 53 phần 2, sẽ cho một tên có **nhiều đích**: ta dùng **routing policy** (weighted, latency, failover, geolocation…) và **health check** để chia tải giữa hai bản API ở hai region, và để Route 53 tự chuyển sang bản dự phòng khi bản chính gặp sự cố.
