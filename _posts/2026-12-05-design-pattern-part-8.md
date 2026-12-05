---
layout: post
title:  "318. Design Pattern với Ruby (Bài 8: Proxy)."
date:   2026-12-05 17:07:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Proxy** là một object **đứng thay** cho object thật, có cùng interface, và **kiểm soát việc truy cập** tới object thật: trì hoãn việc tạo nó cho tới khi thật sự cần, kiểm tra quyền trước khi cho gọi, ghi lại mọi lời gọi, hoặc che giấu việc object thật nằm ở máy khác. Trong Rails, mỗi lần viết <mark>user.orders</mark> là bạn đang cầm một proxy trong tay.

#### Vấn đề

Trang báo cáo hiển thị danh sách 12 tháng. Mỗi báo cáo khi tạo ra phải tổng hợp hàng triệu dòng đơn hàng, mất vài chục giây:

```ruby
class SalesReport
  attr_reader :month

  def initialize(month)
    puts "  ...tổng hợp dữ liệu tháng #{month} (rất chậm)"
    @month = month
    @rows = Array.new(month) { |i| (i + 1) * 1_000_000 }
  end

  def total = @rows.sum
end

reports = (1..12).map { |m| SalesReport.new(m) }
puts "Danh sách: #{reports.map(&:month).join(', ')}"
```
```
  ...tổng hợp dữ liệu tháng 1 (rất chậm)
  ...tổng hợp dữ liệu tháng 2 (rất chậm)
  ...tổng hợp dữ liệu tháng 3 (rất chậm)
  ...tổng hợp dữ liệu tháng 4 (rất chậm)
  ...tổng hợp dữ liệu tháng 5 (rất chậm)
  ...tổng hợp dữ liệu tháng 6 (rất chậm)
  ...tổng hợp dữ liệu tháng 7 (rất chậm)
  ...tổng hợp dữ liệu tháng 8 (rất chậm)
  ...tổng hợp dữ liệu tháng 9 (rất chậm)
  ...tổng hợp dữ liệu tháng 10 (rất chậm)
  ...tổng hợp dữ liệu tháng 11 (rất chậm)
  ...tổng hợp dữ liệu tháng 12 (rất chậm)
Danh sách: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
```

Chỉ để in ra số tháng mà phải tổng hợp cả 12 báo cáo. Người dùng thường chỉ bấm vào một hai tháng.

#### Ý tưởng

Đưa cho code bên ngoài một object **trông giống hệt** báo cáo, nhưng bên trong rỗng. Câu hỏi rẻ (tháng mấy?) thì proxy tự trả lời. Câu hỏi đắt (tổng bao nhiêu?) thì proxy mới tạo báo cáo thật, giữ lại, và chuyển lời gọi cho nó.

![Sơ đồ class của Proxy]({{ site.baseurl }}/assets/images/post_318/proxy-uml.svg)

#### Virtual proxy: tạo khi cần

```ruby
class LazySalesReport
  attr_reader :month

  def initialize(month) = @month = month

  def total = real.total

  private

  def real = @real ||= SalesReport.new(@month)
end

reports = (1..12).map { |m| LazySalesReport.new(m) }
puts "Danh sách: #{reports.map(&:month).join(', ')}"

puts "Người dùng bấm vào tháng 3:"
puts reports[2].total
puts reports[2].total
```
```
Danh sách: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
Người dùng bấm vào tháng 3:
  ...tổng hợp dữ liệu tháng 3 (rất chậm)
6000000
6000000
```

Báo cáo tháng 3 được tạo đúng một lần, vào lúc cần. 11 tháng còn lại không tốn gì. Code hiển thị không cần biết nó đang dùng <mark>SalesReport</mark> hay <mark>LazySalesReport</mark>, vì cả hai đều có <mark>month</mark> và <mark>total</mark>.

#### Protection proxy: kiểm quyền

Proxy cũng là chỗ tốt để đặt kiểm tra quyền, giữ object thật không phải biết về người dùng:

```ruby
User = Data.define(:name, :role)

class Document
  def initialize(title) = @title = title
  def read = "Nội dung của #{@title}"
  def destroy = "Đã xóa #{@title}"
end

class GuardedDocument
  class Forbidden < StandardError; end

  def initialize(document, user)
    @document = document
    @user = user
  end

  def read = @document.read

  def destroy
    raise Forbidden, "#{@user.name} không có quyền xóa" unless @user.role == :admin

    @document.destroy
  end
end

doc = Document.new("Hợp đồng thuê nhà")
staff = GuardedDocument.new(doc, User.new(name: "Bình", role: :staff))
admin = GuardedDocument.new(doc, User.new(name: "An", role: :admin))

puts staff.read
begin
  staff.destroy
rescue GuardedDocument::Forbidden => e
  puts e.message
end
puts admin.destroy
```
```
Nội dung của Hợp đồng thuê nhà
Bình không có quyền xóa
Đã xóa Hợp đồng thuê nhà
```

Trong Rails, việc kiểm quyền thường làm ở controller với gem Pundit hoặc CanCanCan. Proxy kiểu này hữu ích khi object được truyền đi xa (vào job, vào thư viện bên ngoài) và bạn muốn chắc chắn quyền đi kèm theo nó.

#### Phiên bản Ruby: proxy động với method_missing

Hai proxy trên phải viết lại từng method. Ruby cho phép viết một proxy **chung cho mọi object** bằng <mark>method_missing</mark>: method nào proxy không có thì Ruby gọi <mark>method_missing</mark>, ta chuyển tiếp cho object thật. Kế thừa <mark>BasicObject</mark> (class gần như trống, không có cả <mark>class</mark>, <mark>inspect</mark>, <mark>==</mark>) để gần như mọi lời gọi đều đi qua proxy:

```ruby
class TracingProxy < BasicObject
  def initialize(target, log)
    @target = target
    @log = log
  end

  def method_missing(name, *args, **kwargs, &block)
    @log << name
    @target.__send__(name, *args, **kwargs, &block)
  end

  def respond_to_missing?(name, include_private = false)
    @target.respond_to?(name, include_private)
  end
end

log = []
list = TracingProxy.new([3, 1, 2], log)

list << 5
p list.sort
p list.class
p log
```
```
[1, 2, 3, 5]
Array
[:<<, :sort, :class]
```

Proxy "trong suốt" tới mức <mark>list.class</mark> trả lời <mark>Array</mark>: lời gọi <mark>class</mark> cũng bị chuyển tiếp. Đó là ưu điểm (code bên ngoài không phân biệt được) và cũng là nhược điểm (debug rất dễ nhầm). Vài lưu ý khi dùng <mark>method_missing</mark>:
- Luôn viết kèm <mark>respond_to_missing?</mark> nếu proxy kế thừa <mark>Object</mark>, để <mark>respond_to?</mark> trả lời đúng.
- Chậm hơn gọi method thường. Proxy nằm trên đường đi nóng thì nên định nghĩa method tường minh (hoặc dùng <mark>define_method</mark> lúc khởi tạo).
- Lỗi gõ sai tên method sẽ bị chuyển tiếp và báo lỗi từ object thật, đôi khi khó hiểu.

#### Proxy trong Rails: association

<mark>user.orders</mark> **không** chạy SQL. Nó trả về một <mark>CollectionProxy</mark>, đứng thay cho danh sách đơn hàng, và chỉ truy vấn khi bạn thật sự cần dữ liệu:

```rb
orders = user.orders            # chưa có query nào
orders = orders.where(status: "paid").order(:created_at) # vẫn chưa
orders.each { |o| puts o.id }   # bây giờ mới chạy SELECT
orders.each { |o| puts o.id }   # dùng lại kết quả đã tải, không query lần nữa
user.orders.create!(total: 100) # proxy tự gắn user_id
```

Đó vừa là virtual proxy (tải khi cần, rồi giữ lại), vừa thêm hành vi riêng cho association (<mark>create!</mark> tự gắn khóa ngoại). Vài proxy khác trong hệ sinh thái Ruby:
- **Remote proxy**: client của gem gọi API (Stripe, AWS SDK...) cho bạn gọi method như object cục bộ, nhưng mỗi lời gọi là một request HTTP.
- <mark>ActiveSupport::Deprecation::DeprecatedConstantProxy</mark>: đứng thay một hằng số cũ, chuyển tiếp mọi lời gọi tới hằng số mới và in cảnh báo deprecated.
- <mark>Delegator</mark> và <mark>SimpleDelegator</mark> (bài 6) cũng dựa trên <mark>method_missing</mark>.

#### Proxy khác Decorator thế nào

Hình dạng code gần như giống nhau: cùng interface, giữ object bên trong, chuyển tiếp lời gọi. Khác nhau ở ý định:

| | Proxy | Decorator |
|---|---|---|
| Mục đích | Kiểm soát **truy cập** tới object thật | **Thêm hành vi** cho object |
| Object thật | Thường do proxy tự tạo, tự quản lý vòng đời | Được truyền từ bên ngoài vào |
| Chồng nhiều lớp | Hiếm | Là chuyện thường |
| Ví dụ | Tải lười, kiểm quyền, gọi từ xa | Log, cache, retry, presenter |

Ranh giới không tuyệt đối: cache có thể gọi là "caching proxy" hay "caching decorator" đều được. Quan trọng là cả team hiểu cùng một ý.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Object tạo tốn kém mà nhiều khi không dùng tới | Object rẻ: <mark>@x ||= ...</mark> ngay trong class là đủ |
| Cần chặn truy cập theo quyền ở mức object | Dùng proxy động cho mọi thứ: khó debug, khó đọc |
| Object thật ở xa (API, service khác) mà muốn gọi như cục bộ | Quên rằng mỗi lời gọi qua remote proxy là một request mạng |

#### Tóm tắt

- Proxy = cùng interface với object thật, kiểm soát khi nào và ai được chạm tới nó.
- Các loại hay gặp: virtual (tải lười), protection (kiểm quyền), remote (gọi từ xa), logging.
- Ruby: <mark>method_missing</mark> + <mark>BasicObject</mark> cho proxy chung mọi object; nhớ <mark>respond_to_missing?</mark>.
- <mark>user.orders</mark> là proxy: chưa chạy SQL cho tới khi cần dữ liệu.

Bài tiếp theo: **Composite**, khi dữ liệu có dạng cây và muốn đối xử với lá và nhánh như nhau.
