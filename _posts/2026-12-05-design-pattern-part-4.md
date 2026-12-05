---
layout: post
title:  "314. Design Pattern với Ruby (Bài 4: Builder)."
date:   2026-12-05 17:03:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Builder** tách việc lắp ráp một object phức tạp thành từng bước nhỏ, gọi lần lượt, rồi mới "đóng gói" ra object cuối cùng. Nếu bạn đã từng viết <mark>Order.where(status: "paid").order(created_at: :desc).limit(20)</mark> thì bạn đã dùng một builder: ActiveRecord lắp câu SQL từng mảnh, chỉ khi cần dữ liệu mới ghép thành câu hoàn chỉnh và chạy.

#### Vấn đề

Cần sinh câu SQL cho trang báo cáo, mỗi màn hình lọc một kiểu. Cách đầu tiên nghĩ tới là một hàm nhận đủ mọi tham số:

```rb
def build_query(table, columns, conditions, order, limit, offset, distinct, group_by)
  # ...
end

build_query("orders", ["id", "total"], { status: "paid" }, nil, 20, nil, false, nil)
```

Đọc dòng gọi hàm không ai biết <mark>nil</mark> thứ hai là gì, <mark>false</mark> là gì. Thêm một tùy chọn là phải sửa mọi chỗ gọi. Trong Java người ta gọi đây là **telescoping constructor**.

Ruby có **keyword argument** nên đỡ hơn nhiều:

```rb
build_query(table: "orders", columns: %w[id total], where: { status: "paid" }, limit: 20)
```

Với object đơn giản, keyword argument là đủ, không cần Builder. Builder đáng giá khi:
- object được lắp **qua nhiều bước**, có bước tùy điều kiện (người dùng có chọn lọc theo ngày không?);
- cần **kiểm tra tính hợp lệ** của cả tổ hợp trước khi tạo;
- muốn kết quả cuối là object **không đổi** (immutable), trong khi quá trình lắp thì cần thay đổi.

#### Ý tưởng

Tạo một object riêng, **builder**, giữ trạng thái đang lắp dở. Mỗi method của builder thêm một phần và trả về chính builder để gọi nối tiếp. Method cuối (<mark>build</mark>, <mark>to_sql</mark>, <mark>result</mark>...) kiểm tra và trả về **product** hoàn chỉnh. Đôi khi có thêm một **director**: object biết sẵn một "công thức" gọi các bước theo thứ tự.

![Sơ đồ class của Builder]({{ site.baseurl }}/assets/images/post_314/builder-uml.svg)

#### Builder có thể thay đổi (mutable)

```ruby
class SqlQuery
  attr_reader :sql

  def initialize(sql) = @sql = sql.freeze
  def to_s = sql
end

class QueryBuilder
  def initialize(table)
    @table = table
    @columns = ["*"]
    @conditions = []
    @order = nil
    @limit = nil
  end

  def select(*cols)
    @columns = cols.map(&:to_s)
    self
  end

  def where(**conds)
    conds.each { |col, val| @conditions << "#{col} = #{quote(val)}" }
    self
  end

  def order(**by)
    @order = by.map { |col, dir| "#{col} #{dir.upcase}" }.join(", ")
    self
  end

  def limit(n)
    @limit = n
    self
  end

  def build
    raise ArgumentError, "limit phải lớn hơn 0" if @limit && @limit <= 0

    parts = ["SELECT #{@columns.join(', ')} FROM #{@table}"]
    parts << "WHERE #{@conditions.join(' AND ')}" if @conditions.any?
    parts << "ORDER BY #{@order}" if @order
    parts << "LIMIT #{@limit}" if @limit
    SqlQuery.new(parts.join(" "))
  end

  private

  def quote(val) = val.is_a?(String) ? "'#{val.gsub("'", "''")}'" : val.to_s
end

query = QueryBuilder.new("orders")
  .select(:id, :total)
  .where(status: "paid", user_id: 7)
  .order(created_at: :desc)
  .limit(20)
  .build

puts query
```
```
SELECT id, total FROM orders WHERE status = 'paid' AND user_id = 7 ORDER BY created_at DESC LIMIT 20
```

Mỗi method trả về <mark>self</mark> nên gọi nối được thành chuỗi (**fluent interface**). Lợi ích thật sự là các bước **tùy điều kiện**:

```ruby
def search(params)
  builder = QueryBuilder.new("orders").select(:id, :total)
  builder.where(status: params[:status]) if params[:status]
  builder.where(user_id: params[:user_id]) if params[:user_id]
  builder.limit(params[:per_page] || 50)
  builder.build
end

puts search(status: "pending")
puts search(user_id: 3, per_page: 10)

begin
  search(per_page: 0)
rescue ArgumentError => e
  puts "Lỗi: #{e.message}"
end
```
```
SELECT id, total FROM orders WHERE status = 'pending' LIMIT 50
SELECT id, total FROM orders WHERE user_id = 3 LIMIT 10
Lỗi: limit phải lớn hơn 0
```

Lỗi được bắt ở <mark>build</mark>, trước khi một câu SQL sai kịp chạy tới database.

> Ví dụ chỉ để minh họa pattern. Trong code thật, đừng tự ghép giá trị vào chuỗi SQL. Hãy để thư viện dùng bind parameter, tránh SQL injection.

#### Cái bẫy của builder mutable

Builder mutable có một vấn đề khi **dùng chung**:

```ruby
paid = QueryBuilder.new("orders").where(status: "paid")

top5 = paid.limit(5)
recent = paid.order(created_at: :desc)

puts top5.build
puts paid.equal?(top5)
```
```
SELECT * FROM orders WHERE status = 'paid' ORDER BY created_at DESC LIMIT 5
true
```

Muốn hai câu khác nhau, nhưng <mark>paid</mark>, <mark>top5</mark> và <mark>recent</mark> là **cùng một object**: câu "top 5" bị dính luôn <mark>ORDER BY</mark> của câu kia.

#### Phiên bản Ruby: builder bất biến với Data

Cách ActiveRecord giải quyết: mỗi bước **trả về một builder mới**, không sửa builder cũ. Ruby 3.2 có <mark>Data</mark>, một struct bất biến kèm sẵn method <mark>with</mark> để tạo bản sao đã đổi vài trường. Viết builder bất biến chỉ vài dòng:

```ruby
Query = Data.define(:table, :columns, :conditions, :order_by, :max) do
  def self.from(table) = new(table:, columns: ["*"], conditions: [], order_by: nil, max: nil)
  def self.quote(val) = val.is_a?(String) ? "'#{val.gsub("'", "''")}'" : val.to_s

  def select(*cols) = with(columns: cols.map(&:to_s))
  def where(**conds) = with(conditions: conditions + conds.map { |c, v| "#{c} = #{Query.quote(v)}" })
  def order(**by) = with(order_by: by.map { |c, d| "#{c} #{d.upcase}" }.join(", "))
  def limit(n) = with(max: n)

  def to_sql
    sql = "SELECT #{columns.join(', ')} FROM #{table}"
    sql += " WHERE #{conditions.join(' AND ')}" if conditions.any?
    sql += " ORDER BY #{order_by}" if order_by
    sql += " LIMIT #{max}" if max
    sql
  end
end

paid = Query.from("orders").where(status: "paid")
top5 = paid.limit(5)
recent = paid.order(created_at: :desc)

puts paid.to_sql
puts top5.to_sql
puts recent.to_sql
```
```
SELECT * FROM orders WHERE status = 'paid'
SELECT * FROM orders WHERE status = 'paid' LIMIT 5
SELECT * FROM orders WHERE status = 'paid' ORDER BY created_at DESC
```

Ba câu độc lập, <mark>paid</mark> giữ nguyên. Đổi lại, mỗi bước tạo thêm một object nhỏ, cái giá không đáng kể so với một lần gọi database.

#### Builder kiểu block

Ruby còn một dạng builder rất quen: truyền một **block**, bên trong block gọi các bước. Gemspec là ví dụ ai cũng từng thấy:

```rb
Gem::Specification.new do |spec|
  spec.name    = "my_gem"
  spec.version = "0.1.0"
  spec.authors = ["Thach"]
end
```

Tự viết một builder như vậy, kết hợp <mark>instance_eval</mark> để bỏ luôn tham số block, ta có một **DSL** nhỏ:

```ruby
Email = Data.define(:to, :subject, :body)

class EmailBuilder
  def self.build(&block)
    builder = new
    builder.instance_eval(&block)
    builder.result
  end

  def initialize = @lines = []
  def to(address) = @to = address
  def subject(text) = @subject = text
  def line(text) = @lines << text

  def result
    raise ArgumentError, "thiếu người nhận" unless @to

    Email.new(to: @to, subject: @subject || "(không tiêu đề)", body: @lines.join("\n"))
  end
end

email = EmailBuilder.build do
  to "an@example.com"
  subject "Đơn #42 đã giao"
  line "Chào An,"
  line "Đơn hàng của bạn đã được giao thành công."
end

puts email.subject
puts email.body
p email.frozen?
```
```
Đơn #42 đã giao
Chào An,
Đơn hàng của bạn đã được giao thành công.
true
```

<mark>instance_eval</mark> chạy block với <mark>self</mark> là builder, nên gọi được <mark>to</mark>, <mark>subject</mark> mà không cần tiền tố. Đổi lại, bên trong block không gọi được method của object bên ngoài một cách trực tiếp. Vì vậy nhiều thư viện cho chọn cả hai kiểu: block có tham số (<mark>do |spec|</mark>) hoặc không.

#### Director: công thức lắp có sẵn

Khi cùng một chuỗi bước lặp lại ở nhiều nơi, gom chúng thành một method có tên. Trong Rails đó chính là **scope**: scope là director, relation là builder.

```rb
class Order < ApplicationRecord
  scope :paid, -> { where(status: "paid") }
  scope :recent, ->(n = 20) { order(created_at: :desc).limit(n) }
end

Order.paid.recent(5).to_sql
# SELECT "orders".* FROM "orders" WHERE "orders"."status" = 'paid'
#   ORDER BY "orders"."created_at" DESC LIMIT 5
```

#### Builder trong Ruby và Rails

- <mark>ActiveRecord::Relation</mark>: builder bất biến, chỉ chạy SQL khi bạn cần dữ liệu (<mark>each</mark>, <mark>to_a</mark>, <mark>first</mark>...).
- Router: <mark>Rails.application.routes.draw do ... end</mark> là builder kiểu block, lắp bảng route.
- **Jbuilder**: lắp JSON từng trường; **Nokogiri::XML::Builder**: lắp XML từng thẻ.
- <mark>String.new</mark> + <mark><<</mark>, <mark>StringIO</mark>: builder đơn giản nhất cho chuỗi dài.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Object lắp qua nhiều bước, có bước tùy điều kiện | Object ít tham số: keyword argument là đủ |
| Cần kiểm tra cả tổ hợp trước khi tạo | Builder chỉ copy y nguyên từng tham số vào constructor |
| Muốn product bất biến, hoặc muốn một DSL dễ đọc | DSL quá "thông minh" khiến đọc code phải đoán |

#### Tóm tắt

- Builder: lắp từng bước, kiểm tra ở bước cuối, trả về product hoàn chỉnh.
- Trong Ruby, keyword argument thay được Builder cho object đơn giản.
- Builder dùng chung thì nên bất biến: mỗi bước trả về bản mới, <mark>Data#with</mark> giúp việc này gọn gàng.
- Builder kiểu block + <mark>instance_eval</mark> là cách Ruby làm DSL.

Bài tiếp theo mở đầu nhóm Structural với **Adapter**: làm sao cho hai thứ không khớp nhau làm việc được với nhau.
