---
layout: post
title:  "319. Design Pattern với Ruby (Bài 9: Composite)."
date:   2026-12-05 17:08:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Composite** dùng cho dữ liệu có dạng **cây**: một nút có thể là phần tử đơn lẻ (lá) hoặc một nhóm chứa các nút khác (nhánh). Pattern cho lá và nhánh **chung một interface**, nên code bên ngoài gọi <mark>total</mark> trên một món lẻ hay trên cả một combo lồng ba tầng đều giống nhau. Thư mục và file, menu và menu con, sơ đồ tổ chức công ty, cây cú pháp của trình biên dịch đều là composite.

#### Vấn đề

Quán ăn bán món lẻ và bán **combo**. Combo có thể chứa món lẻ, cũng có thể chứa combo nhỏ hơn, mỗi combo có mức giảm giá riêng. Không có pattern, mọi đoạn code đụng tới giỏ hàng đều phải tự hỏi "đây là món hay combo?":

```ruby
def messy_total(part)
  if part[:children]
    sum = part[:children].sum { |child| messy_total(child) }
    sum * (100 - part[:discount]) / 100
  else
    part[:price]
  end
end

lunch = { name: "Combo trưa", discount: 5, children: [{ name: "Phở", price: 55_000 }, { name: "Trà đá", price: 5_000 }] }
puts messy_total(lunch)
```
```
57000
```

Rồi hàm đếm số món, hàm in hóa đơn, hàm kiểm tra tồn kho... hàm nào cũng có cái <mark>if part[:children]</mark> và lời gọi đệ quy, mỗi chỗ viết một kiểu. Thêm loại nút mới (ví dụ "món tặng kèm" giá 0) là sửa tất cả.

#### Ý tưởng

Định nghĩa một interface chung cho mọi nút (**Component**): <mark>total</mark>, <mark>count</mark>, <mark>lines</mark>. **Leaf** (món lẻ) tự trả lời. **Composite** (combo) trả lời bằng cách hỏi các con rồi gộp kết quả. Đệ quy nằm sẵn trong cấu trúc, không ai phải viết <mark>if</mark>.

![Sơ đồ class của Composite]({{ site.baseurl }}/assets/images/post_319/composite-uml.svg)

#### Cài đặt

```ruby
def vnd(amount) = "#{amount.to_s.reverse.scan(/\d{1,3}/).join('.').reverse}đ"

class Dish
  attr_reader :name

  def initialize(name, price)
    @name = name
    @price = price
  end

  def total = @price
  def count = 1
  def lines(depth = 0) = ["#{'  ' * depth}- #{name}: #{vnd(total)}"]
  def each = yield(self)
end

class Combo
  include Enumerable

  attr_reader :name

  def initialize(name, discount: 0)
    @name = name
    @discount = discount
    @children = []
  end

  def add(*parts)
    @children.concat(parts)
    self
  end

  def total = @children.sum(&:total) * (100 - @discount) / 100
  def count = @children.sum(&:count)

  def lines(depth = 0)
    head = "#{'  ' * depth}+ #{name} (giảm #{@discount}%): #{vnd(total)}"
    [head, *@children.flat_map { |child| child.lines(depth + 1) }]
  end

  # duyệt mọi món lẻ trong cây, ở bất kỳ độ sâu nào
  def each(&block)
    @children.each { |child| child.each(&block) }
  end
end

lunch = Combo.new("Combo trưa", discount: 5)
  .add(Dish.new("Phở bò", 55_000), Dish.new("Trà đá", 5_000))

dessert = Combo.new("Tráng miệng")
  .add(Dish.new("Chè ba màu", 20_000), Dish.new("Sữa chua", 15_000))

family = Combo.new("Combo gia đình", discount: 10)
  .add(lunch, Dish.new("Bánh mì", 25_000), dessert)

puts family.lines
puts "Số món: #{family.count}"
```
```
+ Combo gia đình (giảm 10%): 105.300đ
  + Combo trưa (giảm 5%): 57.000đ
    - Phở bò: 55.000đ
    - Trà đá: 5.000đ
  - Bánh mì: 25.000đ
  + Tráng miệng (giảm 0%): 35.000đ
    - Chè ba màu: 20.000đ
    - Sữa chua: 15.000đ
Số món: 5
```

Code gọi không cần biết đang cầm món lẻ hay combo:

```ruby
cart = [family, Dish.new("Cà phê sữa", 29_000), lunch]
puts "Tổng giỏ hàng: #{vnd(cart.sum(&:total))}"
```
```
Tổng giỏ hàng: 191.300đ
```

#### Duyệt cây bằng Enumerable

Vì <mark>Combo</mark> có <mark>each</mark> duyệt mọi món lẻ trong cây, thêm <mark>include Enumerable</mark> là có ngay cả bộ công cụ tìm kiếm, lọc, nhóm trên toàn cây, không phải viết thêm đệ quy nào:

```ruby
p family.map(&:name)
p family.select { |dish| dish.total < 20_000 }.map(&:name)
p family.max_by(&:total).name
p family.include?(family.find { |dish| dish.name == "Bánh mì" })
```
```
["Phở bò", "Trà đá", "Bánh mì", "Chè ba màu", "Sữa chua"]
["Trà đá", "Sữa chua"]
"Phở bò"
true
```

<mark>Dish#each</mark> chỉ <mark>yield</mark> chính nó, nên ở mỗi nút, lá và nhánh lại trả lời cùng một câu hỏi theo cách của mình. Đây là điểm mạnh nhất của Composite: các thao tác mới được viết **một lần** trên interface chung.

#### "Transparent" hay "safe"?

Có một câu hỏi thiết kế: method <mark>add</mark> có nên nằm trong interface chung không?
- **Transparent**: lá cũng có <mark>add</mark> (nhưng ném lỗi). Code bên ngoài đối xử hoàn toàn như nhau, đổi lại có thể gọi nhầm <mark>add</mark> trên lá lúc chạy.
- **Safe**: chỉ composite có <mark>add</mark>. Không gọi nhầm được, nhưng code dựng cây phải biết mình đang cầm loại nào.

Trong Ruby, cách "safe" tự nhiên hơn: lá đơn giản là không có <mark>add</mark>. Nếu cần kiểm tra, dùng <mark>respond_to?(:add)</mark> chứ đừng <mark>is_a?(Combo)</mark>.

```ruby
[Dish.new("Bánh flan", 15_000), Combo.new("Combo sáng")].each do |node|
  puts "#{node.name}: #{node.respond_to?(:add) ? 'nhóm, thêm được món' : 'món lẻ'}"
end
```
```
Bánh flan: món lẻ
Combo sáng: nhóm, thêm được món
```

#### Composite trong Ruby và Rails

- **Arel** (thứ đứng sau ActiveRecord): <mark>where(a).or(where(b))</mark> tạo cây node <mark>Arel::Nodes::Grouping</mark>, <mark>And</mark>, <mark>Or</mark>, <mark>Equality</mark>... Mỗi node biết tự chuyển thành SQL, node cha ghép SQL của các con.
- **RSpec**: <mark>describe</mark> là composite chứa <mark>it</mark> (lá) và <mark>describe</mark> lồng nhau. Chạy một nhóm là chạy mọi thứ bên trong, <mark>before</mark> của nhóm cha áp dụng cho cả nhóm con.
- **Cây DOM, Nokogiri, Prism**: node HTML, node XML, node cú pháp Ruby đều là cây composite; <mark>node.children</mark>, <mark>node.text</mark> hoạt động ở mọi tầng.
- **Comment lồng nhau, danh mục sản phẩm**: model có <mark>belongs_to :parent</mark> và <mark>has_many :children</mark> cùng bảng, view render partial đệ quy chính nó.

```rb
class Category < ApplicationRecord
  belongs_to :parent, class_name: "Category", optional: true
  has_many :children, class_name: "Category", foreign_key: :parent_id

  def product_count = products.count + children.sum(&:product_count)
end
```

Lưu ý với cây trong database: duyệt đệ quy như trên chạy một query cho mỗi node (N+1). Cây lớn thì cần cách lưu khác (closure table, materialized path, CTE đệ quy của PostgreSQL) hoặc gem như ancestry, closure_tree.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Dữ liệu tự nhiên có dạng cây, lồng bao nhiêu tầng cũng được | Chỉ có đúng hai tầng cố định (đơn hàng → dòng đơn hàng): hai class bình thường là đủ |
| Muốn thao tác trên một phần tử và trên cả nhóm như nhau | Lá và nhánh có quá ít điểm chung, ép chung interface thành gượng ép |
| Thường xuyên thêm thao tác mới duyệt toàn cây | Cây rất lớn lưu trong database: cần chiến lược truy vấn, không chỉ pattern |

#### Tóm tắt

- Composite = lá và nhánh chung một interface; nhánh trả lời bằng cách hỏi con rồi gộp lại.
- Đệ quy nằm trong cấu trúc, code bên ngoài không còn <mark>if is_a?</mark>.
- Hiện thực <mark>each</mark> + <mark>Enumerable</mark> để có toàn bộ công cụ duyệt cây miễn phí.
- Arel, RSpec, DOM đều là composite.

Bài 10 mở đầu nhóm Behavioral với pattern có lẽ hữu ích nhất trong cả series: **Strategy**.
