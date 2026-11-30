# Custom 3D Models (自定义 3D 模型目录)

Drop custom `.glb` or `.gltf` 3D character models into this directory (`assets/models/`) and select them from the system tray menu to replace the default procedural Naiwa character.

将自定义的 `.glb` 或 `.gltf` 3D 角色模型放入本目录，即可在系统托盘菜单中选择加载，替换默认程序化生成的奶娃角色。

## Recommended Animation Clip Names (推荐动画剪辑名称)

If your model includes embedded skeletal animations, name clips using any of the following keywords (case-insensitive substring matching is supported) so they bind automatically to each interaction phase:

- `walk`  — Walking into the screen toward the target file (走入屏幕)
- `laugh` — Belly-laugh intro and victory laugh (叉腰大笑 / 胜利大笑)
- `point` — Pointing at the target file while asking "是它吗？" (指向文件询问)
- `eat`   — Swallowing and chewing the file (吞咽与咀嚼)
- `burp`  — Patting belly and burping after eating (拍肚打嗝)
- `run`   — Running away off-screen after finishing (撒腿狂奔离场)
- `sad`   — Retreating when canceled or unable to eat a locked file (取消或文件被占用时委屈离场)

## Automatic Normalization (自动归一化说明)

- Models are automatically centered horizontally, grounded on `Y = 0`, and scaled to match the default Naiwa visual height (~220px).
- Models without embedded animation clips still work: procedural bobbing, swaying, squash-and-stretch, and bounce animations are applied automatically as a fallback.
