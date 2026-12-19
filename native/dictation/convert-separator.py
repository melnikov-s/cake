# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["coremltools==9.0", "numpy==2.2.6", "torch==2.7.0"]
# ///
"""Build-time only: fixed-shape Core ML adaptation of Joris Cosentino's
ConvTasNet_Libri2Mix_sepclean_16k. See Separator-NOTICE.txt for attribution.
"""
import hashlib
from pathlib import Path
import shutil
import sys

import coremltools as ct
import torch
from torch.nn import functional as F


class Separator(torch.nn.Module):
    def __init__(self, checkpoint):
        super().__init__()
        if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != (
            '8d97f012f7b2f22bb79cb0d0983a7ba27a52c1796ee3f63cbf25b4d28630adce'
        ):
            raise ValueError('Unexpected separator checkpoint')
        self.weights = torch.load(checkpoint, map_location='cpu', weights_only=True)['state_dict']

    def forward(self, audio):
        weights = self.weights

        def conv(x, name, **kw):
            return F.conv1d(x, weights[name + '.weight'], weights[name + '.bias'], **kw)

        def norm(x, name):
            # Global layer normalization over time and channels, per-channel affine.
            centered = x - x.mean((1, 2), keepdim=True)
            scale = torch.rsqrt((centered * centered).mean((1, 2), keepdim=True) + 1e-8)
            return centered * scale * weights[name + '.gamma'][:, None] + weights[name + '.beta'][:, None]

        encoded = F.conv1d(audio, weights['encoder.filterbank._filters'], stride=16)
        x = conv(norm(encoded, 'masker.bottleneck.0'), 'masker.bottleneck.1')
        skip = 0
        for index in range(24):
            block = f'masker.TCN.{index}.'
            shared = block + 'shared_block.'
            dilation = 2 ** (index % 8)
            h = conv(x, shared + '0')
            h = norm(F.prelu(h, weights[shared + '1.weight']), shared + '2')
            h = conv(h, shared + '3', groups=512, dilation=dilation, padding=dilation)
            h = norm(F.prelu(h, weights[shared + '4.weight']), shared + '5')
            x = x + conv(h, block + 'res_conv')
            skip = skip + conv(h, block + 'skip_conv')
        mask = conv(F.prelu(skip, weights['masker.mask_net.0.weight']), 'masker.mask_net.1')
        sources = F.relu(mask).reshape(2, 512, -1) * encoded
        return F.conv_transpose1d(sources, weights['decoder.filterbank._filters'], stride=16)


torch.set_num_threads(2)
example = torch.randn(1, 1, 25600) * 0.04
traced = torch.jit.trace(Separator(Path(sys.argv[1])).eval(), example)
model = ct.convert(
    traced,
    inputs=[ct.TensorType(name='audio', shape=example.shape)],
    outputs=[ct.TensorType(name='sources')],
    minimum_deployment_target=ct.target.macOS14,
    compute_precision=ct.precision.FLOAT32,
    compute_units=ct.ComputeUnit.CPU_AND_GPU,
)
shutil.copytree(model.get_compiled_model_path(), sys.argv[2])
