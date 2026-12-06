# 第三方组件与许可

本项目自身以 MIT 发布，但仓库里打包了以下第三方产物，它们的版权与许可归各自作者。

## app/vendor/docscan/

图像处理核心（边缘检测、透视裁正、滤镜、PDF 编码），Rust 编译成 WebAssembly。

- 来源：OpenDocScan（https://gitlab.com/opendocscan/opendocscan，fork 自 ScanScan）
- 许可：MIT
- 本项目未修改其接口，只作为构建产物引用。

## app/vendor/edge/lcnet100.onnx

页面四角检测模型（DocAligner，LCNet100 变体，heatmap regression）。

- 项目：DocAligner — https://github.com/DocsaidLab/DocAligner
- 发布页：https://docsaid.org/en/models/docaligner
- 许可：Apache License 2.0，允许商用与再分发；再分发需保留许可与声明。
- 文件：`lcnet100_h_e_bifpn_256_fp32.onnx`，4,767,987 字节
- SHA-256：`f4117b786e3a18470f3865c93f3c2bd69d9b998edd60f385574a5c665e79594e`
- 预处理/后处理参考官方 ONNX 示例（BGR、256×256、ImageNet 均值方差；热力图取峰值邻域加权质心）。

## app/vendor/ocr/

OCR 文字识别模型（PP-OCRv5 mobile，检测 + 识别），ONNX 格式，跑在浏览器里。

- 项目：PaddleOCR — https://github.com/PaddlePaddle/PaddleOCR
- 发布页（ONNX 转换版）：RapidOCR — https://github.com/RapidAI/RapidOCR
- 许可：Apache License 2.0
- 文件：
  - `ppocr_v5_det.onnx`（ch_PP-OCRv5_det_mobile），4,819,576 字节，SHA-256 `4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae`
  - `ppocr_v5_rec.onnx`（ch_PP-OCRv5_rec_mobile），16,631,306 字节，SHA-256 `5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5`
  - `ppocrv5_dict.txt`（字符表），74,012 字节，SHA-256 `d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b`
- 预处理/后处理按 PaddleOCR 官方流程：检测输入 RGB、缩到长边 ≤ 960、ImageNet 均值方差归一化，DB 概率图二值化取连通域并按面积周长比例外扩；识别输入高 48、`(x/255-0.5)/0.5` 归一化、CTC 贪心解码。

## app/vendor/ort/

ONNX Runtime Web 的 WebAssembly 运行时（`ort.wasm.min.mjs`、`ort-wasm-simd-threaded.mjs`、`ort-wasm-simd-threaded.wasm`）。

- 项目：https://github.com/microsoft/onnxruntime
- 版本：onnxruntime-web 1.22.0（从 npm dist 复制）
- 许可：MIT

## 说明

- 以上组件全部随仓库分发，运行时不访问任何 CDN 或第三方接口。
- 若你二次分发本项目，请一并保留本文件与各组件自带的许可声明。